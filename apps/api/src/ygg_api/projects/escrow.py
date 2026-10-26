"""Open projects: projects that are not end-to-end encrypted (spec §8, specs/ygg1 1.10).

A project is open when its log carries an admin-signed `escrow` record naming the server's
escrow key (``YGG_OPEN_PROJECTS_KEY``), which only a log without an epoch can take: an admin
chooses it once, before keying the project, and nothing undoes it. From then on every epoch
record comes with the epoch's private key sealed to that key (purpose `bound-epoch-key`, bound to
the log's root), which the server checks and stores, so that it can wrap the current epoch key
to a member whose keys the log binds without waiting for an admin's browser.

The server holds the project key of an open project and never uses it for anything but those
wraps: the API still never decrypts. An end-to-end encrypted project is unaffected, and its
clients never wrap to the escrow key, since their verified log has no `escrow` record.
"""

from typing import Annotated

from fastapi import APIRouter, Response
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit
from ygg_api.auth.models import User
from ygg_api.auth.sessions import AppSettings, CurrentAuth
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.projects import log
from ygg_api.projects.authz import Permission, ProjectAccess, allowed
from ygg_api.projects.models import KeyEpoch, KeyWrap, Project
from ygg_api.schema import ApiModel, Base64Bytes
from ygg_api.settings import Settings
from yggdrasil_processor.crypto import LogState, Ygg1Error, open_key, public_key_of, seal_key


def private_key(settings: Settings) -> bytes | None:
    """The server's escrow private key, or None when open projects are off."""
    if settings.open_projects_key is None:
        return None
    return bytes.fromhex(settings.open_projects_key.get_secret_value())


def public_key(settings: Settings) -> bytes | None:
    key = private_key(settings)
    return None if key is None else public_key_of(key)


def _held_key(settings: Settings, state: LogState) -> bytes:
    """The private key of the log's escrow key: refused while the server holds another one."""
    key = private_key(settings)
    if key is None or state.escrow is None or public_key_of(key) != state.escrow:
        raise ProblemError(
            409,
            "escrow-key-missing",
            "The server does not hold this open project's escrow key (YGG_OPEN_PROJECTS_KEY).",
        )
    return key


def check_rotation(
    settings: Settings,
    project: Project,
    state: LogState,
    epoch: int,
    epoch_public_key: bytes,
    sealed: bytes | None,
) -> bytes | None:
    """The escrow wrap of a new epoch: required, and checked to open to its key, in an open
    project; refused in an end-to-end encrypted one. ``state`` is the log after the epoch."""
    if state.escrow is None:
        if sealed is not None:
            raise ProblemError(
                422, "escrow-rejected", "This project is end-to-end encrypted: send no escrow."
            )
        return None
    if sealed is None:
        raise ProblemError(
            422, "escrow-required", "An open project's epoch key is also wrapped to the server."
        )
    try:
        opened = open_key(
            _held_key(settings, state),
            sealed,
            purpose="bound-epoch-key",
            subject_id=str(project.id),
            epoch=epoch,
            root=state.root,
        )
    except Ygg1Error:
        raise ProblemError(
            422, "escrow-rejected", "The escrow wrap does not open to the epoch key."
        ) from None
    if public_key_of(opened) != epoch_public_key:
        raise ProblemError(422, "escrow-rejected", "The escrow wrap holds another epoch's key.")
    return sealed


async def issue_wrap(
    db: AsyncSession, settings: Settings, project: Project, state: LogState, user: User
) -> bool:
    """Wrap the current epoch key of an open project to ``user`` from its escrow, if the log
    binds the user's current X25519 key as a member's (purpose `epoch-key`, as an admin's client
    wraps it). False for an end-to-end encrypted project, or a user the log does not bind."""
    if not project.open or project.epoch == 0:
        return False
    member = state.members.get(str(user.id))
    if member is None or user.x25519_public is None or member.x25519 != user.x25519_public:
        return False
    sealed = await db.scalar(
        select(KeyEpoch.escrow).where(
            KeyEpoch.project_id == project.id, KeyEpoch.epoch == project.epoch
        )
    )
    if sealed is None:
        raise ProblemError(409, "escrow-key-missing", "This epoch has no escrow wrap.")
    key = open_key(
        _held_key(settings, state),
        sealed,
        purpose="bound-epoch-key",
        subject_id=str(project.id),
        epoch=project.epoch,
        root=state.root,
    )
    wrapped = seal_key(
        member.x25519, key, purpose="epoch-key", subject_id=str(project.id), epoch=project.epoch
    )
    # Two requests may issue it at once: the later one's wrap, as good, replaces the first.
    await db.execute(
        insert(KeyWrap)
        .values(project_id=project.id, recipient_id=user.id, epoch=project.epoch, key=wrapped)
        .on_conflict_do_update(
            index_elements=[KeyWrap.project_id, KeyWrap.recipient_id, KeyWrap.epoch],
            set_={"key": wrapped},
        )
    )
    return True


router = APIRouter(prefix="/projects/{project_id}", tags=["keys"])


class EscrowKey(ApiModel):
    public_key: Base64Bytes
    """The server's X25519 escrow key, which an `escrow` record names."""


@router.get("/escrow-key")
async def get_escrow_key(
    access: Annotated[ProjectAccess, allowed(Permission.MEMBERS_MANAGE)], settings: AppSettings
) -> EscrowKey:
    """The key an admin names in the `escrow` record that makes the project open; 404
    `open-projects-off` when this server takes no open projects."""
    key = public_key(settings)
    if key is None:
        raise ProblemError(404, "open-projects-off", "This server takes no open projects.")
    return EscrowKey(public_key=key)


@router.post("/escrow", status_code=204, response_class=Response)
async def make_open(
    body: log.SignedRecord,
    access: Annotated[ProjectAccess, allowed(Permission.MEMBERS_MANAGE, lock=True)],
    auth: CurrentAuth,
    settings: AppSettings,
    db: Session,
) -> Response:
    """Make the project open, not end-to-end encrypted, with a signed `escrow` record naming the
    server's escrow key: only before the project is keyed (409 `project-keyed`), and for good."""
    project = access.project
    record = log.decode(body, project, auth.user)
    if record.type != "escrow":
        raise ProblemError(422, "record-rejected", "Expected an escrow record.")
    key = public_key(settings)
    if key is None:
        raise ProblemError(404, "open-projects-off", "This server takes no open projects.")
    if project.epoch != 0:
        raise ProblemError(409, "project-keyed", "A keyed project stays end-to-end encrypted.")
    if record.bytes_field("x25519") != key:
        raise ProblemError(422, "escrow-rejected", "Name this server's escrow key.")
    await log.append(db, project, body, record)
    project.open = True
    await audit.append(
        db,
        audit.AuditAction.PROJECT_OPEN,
        actor_id=auth.user.id,
        object_id=project.id,
        project_id=project.id,
    )
    await db.commit()
    return Response(status_code=204)
