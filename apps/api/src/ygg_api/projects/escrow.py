"""Open projects: projects that are not end-to-end encrypted (spec §8, specs/ygg1 1.10).

A project is open when its log carries an admin-signed `escrow` record naming the server's
escrow key (``YGG_OPEN_PROJECTS_KEY``), which only a log without an epoch can take: an admin
chooses it once, before keying the project, and nothing undoes it. From then on every epoch
record comes with the epoch's private key sealed to that key (purpose `bound-epoch-key`, bound to
the log's root), which the server checks and stores, so that it can wrap the current epoch key
to a member whose keys the log binds without waiting for an admin's browser.

The server holds the project key of an open project and uses it only for those wraps and, since
YGG1 1.14, to grant processors the inputs of the automatic jobs it starts itself
(``processors.autorun``): the API still never decrypts. An end-to-end encrypted project is
unaffected, and its clients never wrap to the escrow key, since their verified log has no
`escrow` record.

Since YGG1 1.11 the server also admits an open project's invitees itself, once an admin named
its Ed25519 key in an `escrow-signer` record: it signs an `escrow-admission` binding the
invitee's keys to their pending invitation (never one as admin, never a key change) and wraps
the key from the escrow. It does so when an invitee with keys is invited, when an invitee sets
up keys (a job, ``admit_invitee``), at the invitee's next request (``admit_me``, from their
invitations list) and when the `escrow-signer` record lands. Clients accept
such a record only when their own verified log has the `escrow` and `escrow-signer` records.
"""

import logging
import uuid
from typing import Annotated

import procrastinate
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi import APIRouter, Response
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit, jobs
from ygg_api.auth.models import User
from ygg_api.auth.sessions import AppSettings, CurrentAuth
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.projects import log
from ygg_api.projects.authz import Permission, ProjectAccess, Role, allowed
from ygg_api.projects.models import KeyEpoch, KeyWrap, Membership, MembershipState, Project
from ygg_api.schema import ApiModel, Base64Bytes
from ygg_api.settings import Settings, get_settings
from yggdrasil_processor.crypto import (
    LogState,
    Record,
    Ygg1Error,
    open_key,
    public_key_of,
    seal_key,
    sign_record,
)

logger = logging.getLogger(__name__)

ADMIT_TASK = "escrow.admit_invitee"

_SIGNER_INFO = b"ygg-api escrow-signer"
"""HKDF info of the server's Ed25519 seed, derived from the escrow key so that the one secret
``YGG_OPEN_PROJECTS_KEY`` holds both (the format leaves the key's origin to the server)."""


def private_key(settings: Settings) -> bytes | None:
    """The server's escrow private key, or None when open projects are off."""
    if settings.open_projects_key is None:
        return None
    return bytes.fromhex(settings.open_projects_key.get_secret_value())


def public_key(settings: Settings) -> bytes | None:
    key = private_key(settings)
    return None if key is None else public_key_of(key)


def signer_seed(settings: Settings) -> bytes | None:
    """The Ed25519 seed the server signs `escrow-admission` records with, or None when open
    projects are off."""
    key = private_key(settings)
    if key is None:
        return None
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=_SIGNER_INFO).derive(key)


def signer_public_key(settings: Settings) -> bytes | None:
    """The server's Ed25519 key, which an `escrow-signer` record names (specs/ygg1 1.11)."""
    seed = signer_seed(settings)
    if seed is None:
        return None
    return Ed25519PrivateKey.from_private_bytes(seed).public_key().public_bytes_raw()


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


async def admit_waiting(
    db: AsyncSession,
    settings: Settings,
    project: Project,
    state: LogState,
    user_id: uuid.UUID | None = None,
) -> LogState:
    """Admit the open project's invitees who wait with keys (``user_id``: only that one) with
    server-signed `escrow-admission` records, and wrap the current epoch key to each from the
    escrow (specs/ygg1 1.11). Only where the log names this server's key as its escrow signer,
    and never an invitation as admin, which replay would refuse. The caller holds the project
    row lock (as ``log.append`` needs) and commits. Returns the state after the records."""
    seed = signer_seed(settings)
    if (
        seed is None
        or state.escrow is None
        or state.escrow_signer is None
        or signer_public_key(settings) != state.escrow_signer
        or project.epoch == 0
    ):
        return state
    query = (
        select(Membership, User)
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.project_id == project.id,
            Membership.state == MembershipState.AWAITING_KEY,
            Membership.invitation_id.is_not(None),
            Membership.role != Role.ADMIN,
        )
        .order_by(Membership.user_id)
        # As an admin's admission does: an identity reset waits, or leaves no keys to bind.
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user_id is not None:
        query = query.where(Membership.user_id == user_id)
    for membership, user in (await db.execute(query)).all():
        invitation = state.invitations.get(str(membership.invitation_id))
        if (
            invitation is None
            or invitation.status != "pending"
            or invitation.role == Role.ADMIN
            or str(user.id) in state.members
            or user.x25519_public is None
            or user.ed25519_public is None
        ):
            continue
        record = Record(
            type="escrow-admission",
            project_id=str(project.id),
            seq=state.head_seq + 1,
            previous=state.head_hash,
            signer=str(project.id),
            fields={
                "userId": str(user.id),
                "invitationId": str(membership.invitation_id),
                "x25519": user.x25519_public,
                "ed25519": user.ed25519_public,
            },
        )
        data, signature = sign_record(seed, record)
        signed = log.SignedRecord(record=data, signature=signature, signer=project.id)
        state = await log.append(db, project, signed, record)
        membership.state = MembershipState.ACTIVE
        membership.record_seq = record.seq
        await issue_wrap(db, settings, project, state, user)
        await audit.append(
            db,
            audit.AuditAction.MEMBER_KEY,
            actor_id=None,
            object_id=user.id,
            project_id=project.id,
        )
    return state


async def admit_me(db: AsyncSession, settings: Settings, user: User) -> bool:
    """Admit ``user`` to every open project where they wait with keys for their invitation
    (``admit_waiting``), each project locked in ID order. The invitee's own requests call it, so
    an invitee gets in at their next request whatever became of the job ``admit_invitee`` (it
    once ran in a worker without the escrow key and admitted nobody). True when it admitted
    someone; the caller commits."""
    if signer_seed(settings) is None or user.x25519_public is None:
        return False
    project_ids = list(
        await db.scalars(
            select(Membership.project_id)
            .join(Project, Project.id == Membership.project_id)
            .where(
                Membership.user_id == user.id,
                Membership.state == MembershipState.AWAITING_KEY,
                Membership.invitation_id.is_not(None),
                Membership.role != Role.ADMIN,
                Project.open.is_(True),
                Project.epoch > 0,
            )
            .order_by(Membership.project_id)
        )
    )
    admitted = False
    for project_id in project_ids:
        project = await db.scalar(select(Project).where(Project.id == project_id).with_for_update())
        if project is None:
            continue
        state = await log.log_state(db, project.id)
        if state is None:
            continue
        after = await admit_waiting(db, settings, project, state, user.id)
        admitted = admitted or after.head_seq != state.head_seq
    return admitted


@jobs.app.task(name=ADMIT_TASK, retry=procrastinate.RetryStrategy(max_attempts=4, wait=15))
async def admit_invitee(project_id: str, user_id: str) -> None:
    """Admit an invitee of an open project who just set up keys (``admit_waiting``)."""
    if signer_seed(get_settings()) is None:
        # Not silently: a worker without YGG_OPEN_PROJECTS_KEY admits nobody (the invitee is
        # still admitted at their next request, by the API, ``admit_me``).
        logger.warning("no YGG_OPEN_PROJECTS_KEY in the worker: invitee %s not admitted", user_id)
        return
    async with jobs.session() as db:
        project = await db.scalar(
            select(Project).where(Project.id == uuid.UUID(project_id)).with_for_update()
        )
        if project is None or not project.open:
            return
        state = await log.log_state(db, project.id)
        if state is not None:
            await admit_waiting(db, get_settings(), project, state, uuid.UUID(user_id))
        await db.commit()


router = APIRouter(prefix="/projects/{project_id}", tags=["keys"])


class EscrowKey(ApiModel):
    public_key: Base64Bytes
    """The server's X25519 escrow key, which an `escrow` record names."""
    signer: Base64Bytes
    """The server's Ed25519 key, which an `escrow-signer` record names (specs/ygg1 1.11)."""


@router.get("/escrow-key")
async def get_escrow_key(
    access: Annotated[ProjectAccess, allowed(Permission.MEMBERS_MANAGE)], settings: AppSettings
) -> EscrowKey:
    """The key an admin names in the `escrow` record that makes the project open; 404
    `open-projects-off` when this server takes no open projects."""
    key, signer = public_key(settings), signer_public_key(settings)
    if key is None or signer is None:
        raise ProblemError(404, "open-projects-off", "This server takes no open projects.")
    return EscrowKey(public_key=key, signer=signer)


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


@router.post("/escrow-signer", status_code=204, response_class=Response)
async def name_escrow_signer(
    body: log.SignedRecord,
    access: Annotated[ProjectAccess, allowed(Permission.MEMBERS_MANAGE, lock=True)],
    auth: CurrentAuth,
    settings: AppSettings,
    db: Session,
) -> Response:
    """Let the server admit the open project's invitees (specs/ygg1 1.11) with a signed
    `escrow-signer` record naming its Ed25519 key, once. Invitees who already wait with keys are
    admitted at once."""
    project = access.project
    record = log.decode(body, project, auth.user)
    if record.type != "escrow-signer":
        raise ProblemError(422, "record-rejected", "Expected an escrow-signer record.")
    signer = signer_public_key(settings)
    if signer is None:
        raise ProblemError(404, "open-projects-off", "This server takes no open projects.")
    if not project.open:
        raise ProblemError(409, "project-not-open", "Only an open project names an escrow signer.")
    if record.bytes_field("ed25519") != signer:
        raise ProblemError(422, "escrow-rejected", "Name this server's signing key.")
    state = await log.append(db, project, body, record)
    await audit.append(
        db,
        audit.AuditAction.PROJECT_ESCROW_SIGNER,
        actor_id=auth.user.id,
        object_id=project.id,
        project_id=project.id,
    )
    await admit_waiting(db, settings, project, state)
    await db.commit()
    return Response(status_code=204)
