"""The export worker's half of `specs/export/api-v1.md` that WP-54c implements: archive parts,
completion and purge confirmations (architecture §18).

**Parts** (`host` destination). The worker cuts its zip stream into chunks held in memory and,
for each buffered chunk, asks for a URL bound to its length and SHA-256 (`parts`). The first
request for an archive part starts its multipart upload under
``exports/{project}/{export}/{random}/part-NNNN.zip`` in the bucket, created with
``ChecksumAlgorithm=SHA256`` so storage verifies every chunk against the signed digest (a
different length is 403, different bytes 400). A part opened under an earlier lease is started
again (its upload aborted), so a new lease keeps the completed parts and redoes only the
unfinished one. Each URL reserves the chunk's length against the project's storage quota, which
its assets and export archives share; past it, the export fails (`export-quota-exceeded`) and its
stored parts are deleted.

``parts/{part}:complete`` checks the chunks against the URLs issued and against ListParts (the
digests storage verified), completes the multipart upload with them, and checks the object's size
(HEAD) and composite checksum; it never reads the archive back. The whole part's SHA-256 is the
worker's statement, kept for the link's index.

**Complete** makes the export `ready`: ``ready_at`` now and ``expires_at`` ``days`` later, audit
`export.ready`, and an email to the admin who created it. For `host` every listed part must be
complete and match; for `worker` the request lists what the worker stored and carries the sealed,
signed location note.

**Purges** (`worker` destination): the worker lists its ended exports (expired, revoked, and,
since review finding G2-L4, failed and cancelled ones it ever held a lease of, whose partial
archive may be on its disk), deletes its copy of each and confirms with ``:purged``
(`export.purge`).
"""

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from botocore.exceptions import ClientError
from fastapi import APIRouter, Response
from pydantic import Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit, jobs
from ygg_api.auth.sessions import AppSettings
from ygg_api.data import assets
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.exports import notify
from ygg_api.exports.api import ExportState, WorkerCaller, leased
from ygg_api.exports.models import (
    ENDED,
    Destination,
    Export,
    ExportChunk,
    ExportPart,
    ExportStatus,
)
from ygg_api.exports.sweep import export_prefix, schedule_purge
from ygg_api.processors.api import Caller, CompleteRequest, epoch_mismatch
from ygg_api.processors.schema import SignedJobError
from ygg_api.projects.models import Project
from ygg_api.schema import UUID7, ApiModel
from ygg_api.storage import AppStorage, Storage, checked_part_headers, checksum_header

Sha256Hex = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
PartNumber = Annotated[int, Field(ge=1, le=9999)]
ChunkNumber = Annotated[int, Field(ge=1, le=10_000)]
MAX_CHUNK_BYTES = 5 * 2**30
"""S3's largest multipart part."""


class PartRequest(ApiModel):
    """`urn:ygg:schema:export:api:part-request:1`."""

    lease: UUID7
    part: PartNumber
    chunk: ChunkNumber
    size: Annotated[int, Field(ge=1, le=MAX_CHUNK_BYTES)]
    sha256: Sha256Hex


class PartResponse(ApiModel):
    """`urn:ygg:schema:export:api:part-response:1`."""

    url: str
    headers: dict[str, str]
    """Send these with the PUT, exactly."""
    expires: datetime


class PartChunk(ApiModel):
    chunk: ChunkNumber
    sha256: Sha256Hex


class PartCompleteRequest(ApiModel):
    """`urn:ygg:schema:export:api:part-complete-request:1`."""

    lease: UUID7
    size: Annotated[int, Field(ge=1)]
    sha256: Sha256Hex
    """The whole part's SHA-256."""
    chunks: Annotated[list[PartChunk], Field(min_length=1, max_length=10_000)]


class ArchivePartIn(ApiModel):
    number: PartNumber
    size: Annotated[int, Field(ge=0)]
    sha256: Sha256Hex


class ExportCompleteRequest(ApiModel):
    """`urn:ygg:schema:export:api:complete-request:1`."""

    lease: UUID7
    parts: Annotated[list[ArchivePartIn], Field(min_length=1, max_length=9999)]
    location: SignedJobError | None = None
    """`worker` destination: where the worker stored the archive, sealed and signed."""


class ExportPurge(ApiModel):
    export: uuid.UUID
    reason: Literal["expired", "revoked", "failed", "cancelled"]


class ExportPurges(ApiModel):
    """`urn:ygg:schema:export:api:purges:1`."""

    exports: list[ExportPurge]


router = APIRouter(prefix="/processors/{processor_id}/exports", tags=["processor"])


def _key(export: Export, number: int) -> str:
    return f"{export_prefix(export)}{secrets.token_hex(16)}/part-{number:04d}.zip"


def _host_only(export: Export) -> None:
    if export.destination is not Destination.HOST:
        raise ProblemError(
            409,
            "export-destination",
            "This export is stored by the worker; the host keeps no parts of it.",
        )


async def _lock_project(db: AsyncSession, caller: Caller) -> Project:
    """The caller's project, locked first (as member writes lock it), so quota reservations
    are serialized."""
    project = await db.scalar(
        select(Project)
        .where(Project.id == caller.project.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if project is None:
        raise ProblemError(404, "not-found", "No such project.")
    return project


async def _drop_upload(storage: Storage, part: ExportPart) -> None:
    if part.object_key is not None and part.upload_id is not None:
        await storage.abort_multipart_upload(part.object_key, part.upload_id)


async def _open_part(
    db: AsyncSession, storage: Storage, export: Export, number: int, lease: uuid.UUID
) -> ExportPart:
    """Part ``number`` of the export, open under ``lease``: started now if it is new or was
    opened under another lease."""
    part = await db.get(ExportPart, (export.id, number), with_for_update=True)
    if part is not None and part.completed_at is not None:
        raise ProblemError(409, "part-complete", f"Archive part {number} is already complete.")
    if part is not None and part.lease_id == lease and part.upload_id is not None:
        return part
    if part is not None:
        await _drop_upload(storage, part)
        await db.execute(
            delete(ExportChunk).where(
                ExportChunk.export_id == export.id, ExportChunk.part == number
            )
        )
    key = _key(export, number)
    upload_id = await storage.create_multipart_upload(key, checksum=True)
    if part is None:
        part = ExportPart(export_id=export.id, number=number)
        db.add(part)
    part.object_key, part.upload_id, part.lease_id = key, upload_id, lease
    await db.flush()
    return part


async def _fail_over_quota(db: AsyncSession, caller: Caller, export: Export) -> ProblemError:
    """Fail the export (its stored parts are then deleted) and commit; the caller raises."""
    export.status = ExportStatus.FAILED
    await audit.append(
        db,
        audit.AuditAction.EXPORT_FAIL,
        actor_id=caller.processor.id,
        object_id=export.id,
        project_id=export.project_id,
    )
    await schedule_purge(db, export)
    await db.commit()
    return ProblemError(
        409,
        "export-quota-exceeded",
        "The project's storage quota (assets and export archives) is full; the export failed.",
    )


@router.post("/{export_id}/parts")
async def request_part_url(
    export_id: uuid.UUID,
    body: PartRequest,
    caller: WorkerCaller,
    db: Session,
    storage: AppStorage,
    settings: AppSettings,
) -> PartResponse:
    """A URL for one buffered chunk of an archive part, bound to its length and SHA-256. The
    first request for a part starts its multipart upload; each URL reserves the chunk's length
    against the project's storage quota, which assets and export archives share (past it, the
    export fails)."""
    project = await _lock_project(db, caller)
    export = await leased(db, caller, export_id, body.lease)
    _host_only(export)
    part = await _open_part(db, storage, export, body.part, body.lease)
    digest = bytes.fromhex(body.sha256)
    previous = await db.get(ExportChunk, (export.id, body.part, body.chunk))
    held = previous.size if previous is not None else 0
    in_use = await assets.storage_used(db, project, complete_only=False)
    if in_use - held + body.size > project.quota_storage_bytes:
        raise await _fail_over_quota(db, caller, export)
    if previous is None:
        db.add(
            ExportChunk(
                export_id=export.id,
                part=body.part,
                chunk=body.chunk,
                size=body.size,
                sha256=digest,
            )
        )
    else:
        previous.size, previous.sha256 = body.size, digest
    if export.status is not ExportStatus.UPLOADING:
        export.status = ExportStatus.UPLOADING
    if part.object_key is None or part.upload_id is None:
        raise RuntimeError("An open part without its upload")
    expires = datetime.now(UTC) + timedelta(seconds=settings.s3_presign_expiry_seconds)
    url = storage.presign_checked_part(
        part.object_key, part.upload_id, body.chunk, body.size, digest
    )
    await db.commit()
    return PartResponse(url=url, headers=checked_part_headers(digest), expires=expires)


def _composite(digests: list[bytes]) -> str:
    """The checksum S3 reports for a multipart object: the SHA-256 of its parts' digests."""
    return checksum_header(hashlib.sha256(b"".join(digests)).digest())


@router.post("/{export_id}/parts/{part}:complete", status_code=204)
async def complete_part(
    export_id: uuid.UUID,
    part: int,
    body: PartCompleteRequest,
    caller: WorkerCaller,
    db: Session,
    storage: AppStorage,
) -> Response:
    """Complete an archive part's multipart upload from the chunks storage verified; never a
    read-back. Repeating it for a completed part with the same size and SHA-256 changes
    nothing."""
    export = await leased(db, caller, export_id, body.lease)
    _host_only(export)
    row = await db.get(ExportPart, (export.id, part), with_for_update=True)
    whole = bytes.fromhex(body.sha256)
    if row is not None and row.completed_at is not None:
        if (row.size, row.sha256) == (body.size, whole):
            return Response(status_code=204)
        raise ProblemError(409, "part-complete", f"Archive part {part} is already complete.")
    if row is None or row.upload_id is None or row.object_key is None or row.lease_id != body.lease:
        raise ProblemError(
            409, "part-not-open", f"Archive part {part} has no upload open under this lease."
        )
    issued = {
        chunk.chunk: chunk
        for chunk in await db.scalars(
            select(ExportChunk).where(ExportChunk.export_id == export.id, ExportChunk.part == part)
        )
    }
    listed = {item.chunk: bytes.fromhex(item.sha256) for item in body.chunks}
    if len(listed) != len(body.chunks) or set(listed) != set(issued):
        raise ProblemError(
            422, "part-mismatch", "List every chunk whose URL was issued for this part, once."
        )
    if any(issued[number].sha256 != digest for number, digest in listed.items()):
        raise ProblemError(
            422, "part-mismatch", "A chunk's SHA-256 differs from the one its URL signs."
        )
    if sum(chunk.size for chunk in issued.values()) != body.size:
        raise ProblemError(422, "size-mismatch", "The part's size is not the sum of its chunks.")
    stored = {
        item["PartNumber"]: item for item in await storage.list_parts(row.object_key, row.upload_id)
    }
    # Some S3 implementations (SeaweedFS, RustFS) verify a part's SHA-256 when it is stored but
    # leave it out of ListParts (WP-76): a part URL signs the checksum, so only a different one
    # proves other bytes. The completed object's checksum is compared below where storage
    # reports it.
    for number, chunk in issued.items():
        found = stored.get(number)
        if (
            found is None
            or found.get("Size") != chunk.size
            or found.get("ChecksumSHA256") not in (None, checksum_header(chunk.sha256))
        ):
            raise ProblemError(
                409, "upload-incomplete", f"Chunk {number} of part {part} is not stored yet."
            )
    order = sorted(issued)
    try:
        await storage.complete_multipart_upload(
            row.object_key,
            row.upload_id,
            [
                {
                    "PartNumber": number,
                    "ETag": stored[number]["ETag"],
                    "ChecksumSHA256": checksum_header(issued[number].sha256),
                }
                for number in order
            ],
        )
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        raise ProblemError(
            422, "upload-invalid", f"Storage refused to complete the part ({code})."
        ) from None
    head = await storage.head(row.object_key)
    reported = head.get("ChecksumSHA256") if head is not None else None
    composite = _composite([issued[number].sha256 for number in order])
    if (
        head is None
        or head["ContentLength"] != body.size
        or (reported is not None and reported.split("-")[0] != composite)
    ):
        await storage.delete(row.object_key)
        await db.delete(row)
        await db.commit()
        raise ProblemError(
            409, "checksum-mismatch", f"Part {part} as stored does not match its chunks."
        )
    row.size, row.sha256, row.completed_at, row.upload_id = (
        body.size,
        whole,
        datetime.now(UTC),
        None,
    )
    await db.execute(
        delete(ExportChunk).where(ExportChunk.export_id == export.id, ExportChunk.part == part)
    )
    await db.commit()
    return Response(status_code=204)


@router.post("/{export_id}/parts/{part}:abort", status_code=204)
async def abort_part(
    export_id: uuid.UUID,
    part: int,
    body: CompleteRequest,
    caller: WorkerCaller,
    db: Session,
    storage: AppStorage,
) -> Response:
    """Drop an unfinished archive part: its upload is aborted and its reservation freed."""
    export = await leased(db, caller, export_id, body.lease)
    _host_only(export)
    row = await db.get(ExportPart, (export.id, part), with_for_update=True)
    if row is None:
        return Response(status_code=204)
    if row.completed_at is not None:
        raise ProblemError(409, "part-complete", f"Archive part {part} is already complete.")
    await _drop_upload(storage, row)
    await db.delete(row)
    await db.commit()
    return Response(status_code=204)


def _contiguous(parts: list[ArchivePartIn]) -> None:
    if [item.number for item in parts] != list(range(1, len(parts) + 1)):
        raise ProblemError(
            422, "invalid-parts", "List every archive part once, numbered from 1 in order."
        )


async def _check_host_parts(db: AsyncSession, export: Export, parts: list[ArchivePartIn]) -> None:
    rows = {
        row.number: row
        for row in await db.scalars(select(ExportPart).where(ExportPart.export_id == export.id))
    }
    if set(rows) != {item.number for item in parts}:
        raise ProblemError(
            409, "parts-incomplete", "Complete every archive part, and only those listed."
        )
    for item in parts:
        row = rows[item.number]
        if row.completed_at is None:
            raise ProblemError(
                409, "parts-incomplete", f"Archive part {item.number} is not complete."
            )
        if (row.size, row.sha256) != (item.size, bytes.fromhex(item.sha256)):
            raise ProblemError(
                422, "part-mismatch", f"Archive part {item.number} was completed otherwise."
            )


async def _record_worker_parts(
    db: AsyncSession, caller: Caller, export: Export, body: ExportCompleteRequest
) -> None:
    if body.location is None:
        raise ProblemError(
            422, "location-required", "A worker-stored archive needs its sealed location."
        )
    # A shared lock, so the epoch cannot rotate before this commits.
    project = await db.scalar(
        select(Project)
        .where(Project.id == caller.project.id)
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    if project is None or body.location.content.epoch != project.epoch:
        raise epoch_mismatch()
    export.location = body.location.model_dump(mode="json", by_alias=True)
    await db.execute(delete(ExportPart).where(ExportPart.export_id == export.id))
    moment = datetime.now(UTC)
    for item in body.parts:
        db.add(
            ExportPart(
                export_id=export.id,
                number=item.number,
                size=item.size,
                sha256=bytes.fromhex(item.sha256),
                completed_at=moment,
            )
        )


@router.post("/{export_id}:complete")
async def complete_export(
    export_id: uuid.UUID, body: ExportCompleteRequest, caller: WorkerCaller, db: Session
) -> ExportState:
    """Make the export `ready` and fix its expiry; repeating it returns the export."""
    export = await leased(db, caller, export_id, body.lease, ended=ExportStatus.READY)
    if export.status is ExportStatus.READY:
        return ExportState.of(export)
    _contiguous(body.parts)
    if export.destination is Destination.HOST:
        if body.location is not None:
            raise ProblemError(
                422, "invalid-location", "The host stores this archive; send no location."
            )
        await _check_host_parts(db, export, body.parts)
    else:
        await _record_worker_parts(db, caller, export, body)
    moment = datetime.now(UTC)
    export.status = ExportStatus.READY
    export.ready_at = moment
    export.expires_at = moment + timedelta(days=export.days)
    await audit.append(
        db,
        audit.AuditAction.EXPORT_READY,
        actor_id=caller.processor.id,
        object_id=export.id,
        project_id=export.project_id,
    )
    await jobs.defer(db, notify.send_ready_email, export_id=str(export.id))
    await db.commit()
    await db.refresh(export)
    return ExportState.of(export)


@router.get("/purges")
async def list_purges(caller: WorkerCaller, db: Session) -> ExportPurges:
    """The worker's `worker`-destination exports that ended (expired, revoked, failed or
    cancelled) after it held a lease, and whose deletion it has not confirmed yet."""
    rows = await db.execute(
        select(Export.id, Export.status)
        .where(
            Export.worker_id == caller.processor.id,
            Export.destination == Destination.WORKER,
            Export.status.in_(ENDED),
            Export.lease_id.is_not(None),
            Export.purged_at.is_(None),
        )
        .order_by(Export.id)
    )
    return ExportPurges(
        exports=[ExportPurge(export=export_id, reason=status.value) for export_id, status in rows]
    )


@router.post("/{export_id}:purged", status_code=204)
async def confirm_purge(export_id: uuid.UUID, caller: WorkerCaller, db: Session) -> Response:
    """Confirm that the worker deleted its copy of an ended export (expired, revoked, failed or
    cancelled)."""
    export = await db.scalar(
        select(Export)
        .where(Export.id == export_id, Export.worker_id == caller.processor.id)
        .with_for_update()
    )
    if export is None:
        raise ProblemError(404, "not-found", "No such export.")
    if export.destination is not Destination.WORKER or export.status not in ENDED:
        raise ProblemError(409, "export-status", "Only an ended worker-stored export is purged.")
    if export.purged_at is None:
        export.purged_at = datetime.now(UTC)
        await audit.append(
            db,
            audit.AuditAction.EXPORT_PURGE,
            actor_id=caller.processor.id,
            object_id=export.id,
            project_id=export.project_id,
        )
        await db.commit()
    return Response(status_code=204)
