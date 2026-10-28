"""The process log (spec §12, `settings.processLog`): what members' clients record of how they
annotate, in batches per annotation session.

A member's client seals each batch as an `annotation-log` small object (YGG1 1.9 §4.1), bound to
the project, the session and its place among the session's batches (`seq`), under a key derived
from the epoch secret and the batch's own ID, and **stores** it here (`PUT`, idempotent: the same
batch again is accepted, another one at a taken place refused). The server keeps the ciphertext
with the plaintext of spec §4 and never reads it; a project whose manifest turns the log `off`
refuses batches. Batches of a deleted session stay, as the session's row does (flagged).

Admins who export **list** the project's batches (`GET`) to grant their keys to an export worker,
which writes them as `annotation_log.jsonl` (specs/export/native-v1.md §12), and **read** them
with their ciphertext (`GET …/annotation-log/batches`) for the statistics page's annotation effort,
which their browser computes after decrypting them. Members who annotate read **their own**
batches the same way (`GET …/annotation-log/mine`), for their own effort; never anyone else's.
"""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Path, Query, Response
from pydantic import Field
from sqlalchemy import select

from ygg_api.annotations import tasks
from ygg_api.annotations.models import AnnotationLogBatch, AnnotationSession
from ygg_api.annotations.sessions import LockedAnnotator, mine
from ygg_api.auth.sessions import CurrentAuth
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.processors.schema import utc
from ygg_api.projects.authz import Permission, ProjectAccess, allowed
from ygg_api.projects.epochs import check_current
from ygg_api.schema import UUID7, ApiModel, Base64Bytes, byte_length

MAX_BATCH_BYTES = 1024 * 1024
"""A batch's ciphertext at most (2,000 events)."""

PAGE = 1000
"""A listing returns at most this many batches."""

CIPHERTEXT_PAGE = 100
"""A listing with the ciphertexts returns at most this many batches (up to 100 MiB)."""

MAX_SEQ = 2**32 - 1

Exporter = Annotated[ProjectAccess, allowed(Permission.DATA_EXPORT)]
Annotator = Annotated[ProjectAccess, allowed(Permission.ANNOTATIONS_WRITE)]


class LogBatchIn(ApiModel):
    id: UUID7
    """The batch's ID, chosen by the client: its key is derived from it."""
    epoch: Annotated[int, Field(ge=1)]
    ciphertext: Annotated[Base64Bytes, byte_length(41, MAX_BATCH_BYTES)]
    """The `annotation-log` small object."""


class LogBatchOut(ApiModel):
    id: uuid.UUID
    session_id: uuid.UUID
    user_id: uuid.UUID
    """The member whose session it is."""
    seq: int
    epoch: int
    size: int
    """The ciphertext's size in bytes."""
    discarded: bool
    """Whether the member deleted the session (its work was reverted)."""
    created: datetime


class LogBatchesPage(ApiModel):
    batches: list[LogBatchOut]
    next: uuid.UUID | None = None
    """Pass as `after` for the next page; null on the last."""


class LogBatchSealed(LogBatchOut):
    ciphertext: Base64Bytes
    """The `annotation-log` small object, as its member's client stored it."""


class LogBatchesSealedPage(ApiModel):
    batches: list[LogBatchSealed]
    next: uuid.UUID | None = None
    """Pass as `after` for the next page; null on the last."""


async def log_level(db: Session, access: ProjectAccess) -> str:
    """The current manifest's `settings.processLog` (`full` when absent or unpublished)."""
    version = access.project.manifest_version
    document = await tasks.manifest(db, access.project.id, version) if version else None
    settings = (document or {}).get("settings") or {}
    level = settings.get("processLog", "full")
    return level if isinstance(level, str) else "full"


router = APIRouter(prefix="/projects/{project_id}", tags=["annotations"])


@router.put(
    "/annotation-sessions/{session_id}/log/{seq}",
    status_code=201,
    responses={200: {"description": "Already stored"}},
)
async def store_log_batch(
    session_id: uuid.UUID,
    seq: Annotated[int, Path(ge=0, le=MAX_SEQ)],
    body: LogBatchIn,
    response: Response,
    access: LockedAnnotator,
    auth: CurrentAuth,
    db: Session,
) -> LogBatchOut:
    """Store batch `seq` of the process log of one of the caller's annotation sessions. The
    same batch again answers 200; another one at that place 409 `log-batch-exists`. A project
    whose manifest turns the log off answers 409 `process-log-off`."""
    row = await mine(db, access, auth.user.id, session_id)
    found = await db.scalar(
        select(AnnotationLogBatch).where(
            AnnotationLogBatch.session_id == row.id, AnnotationLogBatch.seq == seq
        )
    )
    if found is not None:
        if (found.id, found.epoch, found.ciphertext) != (body.id, body.epoch, body.ciphertext):
            raise ProblemError(
                409, "log-batch-exists", "The session already has another batch at this place."
            )
        response.status_code = 200
        return _out(found, row)
    if await log_level(db, access) == "off":
        raise ProblemError(409, "process-log-off", "The project does not keep a process log.")
    check_current(access.project, body.epoch)
    if await db.get(AnnotationLogBatch, body.id) is not None:
        raise ProblemError(409, "id-taken", "Another object uses this ID.")
    batch = AnnotationLogBatch(
        id=body.id,
        project_id=access.project.id,
        session_id=row.id,
        seq=seq,
        epoch=body.epoch,
        ciphertext=body.ciphertext,
    )
    db.add(batch)
    await db.flush()
    await db.refresh(batch)
    await db.commit()
    return _out(batch, row)


async def _page(
    db: Session,
    access: ProjectAccess,
    after: uuid.UUID | None,
    limit: int,
    user_id: uuid.UUID | None = None,
) -> tuple[list[tuple[AnnotationLogBatch, AnnotationSession]], uuid.UUID | None]:
    """A page of the project's batches (with `user_id`, of that member's sessions only) with
    their sessions, in ID order, and the next cursor."""
    query = (
        select(AnnotationLogBatch, AnnotationSession)
        .join(AnnotationSession, AnnotationSession.id == AnnotationLogBatch.session_id)
        .where(AnnotationLogBatch.project_id == access.project.id)
    )
    if user_id is not None:
        query = query.where(AnnotationSession.user_id == user_id)
    if after is not None:
        query = query.where(AnnotationLogBatch.id > after)
    found = (await db.execute(query.order_by(AnnotationLogBatch.id).limit(limit + 1))).all()
    rows = [(batch, session) for batch, session in found[:limit]]
    return rows, (rows[-1][0].id if len(found) > limit else None)


@router.get("/annotation-log")
async def list_log_batches(
    access: Exporter,
    db: Session,
    after: Annotated[uuid.UUID | None, Query(description="`next` of the previous page.")] = None,
    limit: Annotated[int, Query(ge=1, le=PAGE)] = PAGE,
) -> LogBatchesPage:
    """The project's process log batches in ID order, without their ciphertext: what an
    admin's client grants to an export worker."""
    rows, following = await _page(db, access, after, limit)
    return LogBatchesPage(batches=[_out(batch, session) for batch, session in rows], next=following)


@router.get("/annotation-log/batches")
async def read_log_batches(
    access: Exporter,
    db: Session,
    after: Annotated[uuid.UUID | None, Query(description="`next` of the previous page.")] = None,
    limit: Annotated[int, Query(ge=1, le=CIPHERTEXT_PAGE)] = CIPHERTEXT_PAGE,
) -> LogBatchesSealedPage:
    """The project's process log batches in ID order with their ciphertext, for the browser of
    an admin who exports to decrypt (the statistics page's annotation effort). The server never
    reads them."""
    rows, following = await _page(db, access, after, limit)
    return _sealed(rows, following)


@router.get("/annotation-log/mine")
async def read_my_log_batches(
    access: Annotator,
    auth: CurrentAuth,
    db: Session,
    after: Annotated[uuid.UUID | None, Query(description="`next` of the previous page.")] = None,
    limit: Annotated[int, Query(ge=1, le=CIPHERTEXT_PAGE)] = CIPHERTEXT_PAGE,
) -> LogBatchesSealedPage:
    """The batches of the caller's own annotation sessions in ID order with their ciphertext,
    for their browser to decrypt (the statistics page's annotation effort, theirs alone); never
    another member's."""
    rows, following = await _page(db, access, after, limit, auth.user.id)
    return _sealed(rows, following)


def _sealed(
    rows: list[tuple[AnnotationLogBatch, AnnotationSession]], following: uuid.UUID | None
) -> LogBatchesSealedPage:
    return LogBatchesSealedPage(
        batches=[
            LogBatchSealed(**_out(batch, session).model_dump(), ciphertext=batch.ciphertext)
            for batch, session in rows
        ],
        next=following,
    )


def _out(batch: AnnotationLogBatch, session: AnnotationSession) -> LogBatchOut:
    return LogBatchOut(
        id=batch.id,
        session_id=session.id,
        user_id=session.user_id,
        seq=batch.seq,
        epoch=batch.epoch,
        size=len(batch.ciphertext),
        discarded=session.discarded_at is not None,
        created=utc(batch.created_at),
    )
