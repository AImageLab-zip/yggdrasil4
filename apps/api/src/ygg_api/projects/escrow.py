"""The server's keys for server-encrypted ("open") projects, and what it seals with them (spec §8,
specs/ygg1 1.10).

A project is open when its log carries a signed `escrow` record naming the server's escrow key
(``YGG_OPEN_PROJECTS_KEY``), which only a log without an epoch can take: nothing undoes it. From
then on every epoch record comes with the epoch's private key sealed to that key (purpose
`bound-epoch-key`, bound to the log's root), which the server checks and stores, so that it can
wrap the current epoch key to a member whose keys the log binds, or to a processor the log gives
full access, without waiting for an admin's browser.

The server uses the project key it holds only for those wraps and, since YGG1 1.14, to grant
processors the inputs of the automatic jobs it starts itself (``processors.autorun``): the API
never decrypts data. An end-to-end encrypted project is unaffected, and its clients never wrap to
the escrow key, since their verified log has no `escrow` record.

The server also derives from the key an identity for each member of such a project
(``member_identity``), which their browser asks for in place of keys of its own (``identities``).

What the server signs in such a project's log is in ``server``; which rules a project follows is
decided in ``policy``.
"""

import logging
import uuid
from dataclasses import dataclass

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ygg_api.auth.models import User
from ygg_api.errors import ProblemError
from ygg_api.projects.models import KeyEpoch, KeyWrap, LogRecord, Membership, Project
from ygg_api.settings import Settings
from yggdrasil_processor.crypto import (
    LogState,
    Ygg1Error,
    decode_record,
    open_key,
    public_key_of,
    seal_key,
)

logger = logging.getLogger(__name__)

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


_MEMBER_INFO = b"ygg-api member-identity"
"""HKDF info of the identities the server holds for members (``member_identity``)."""


@dataclass(frozen=True)
class MemberIdentity:
    """An identity (specs/ygg1 §10) the server holds for a member of one project."""

    x25519_private: bytes
    ed25519_seed: bytes

    @property
    def x25519(self) -> bytes:
        return public_key_of(self.x25519_private)

    @property
    def ed25519(self) -> bytes:
        seed = Ed25519PrivateKey.from_private_bytes(self.ed25519_seed)
        return seed.public_key().public_bytes_raw()


def member_identity(settings: Settings, membership: Membership) -> MemberIdentity | None:
    """The identity the server holds for this member in this project, derived from its one secret,
    the project, the person and how many times they joined; None when open projects are off. Never
    stored: whoever holds the secret can derive every one, and nobody else any."""
    key = private_key(settings)
    if key is None:
        return None
    info = (
        _MEMBER_INFO
        + membership.project_id.bytes
        + membership.user_id.bytes
        + membership.held_generation.to_bytes(4, "big")
    )
    secret = HKDF(algorithm=hashes.SHA256(), length=64, salt=None, info=info).derive(key)
    return MemberIdentity(secret[:32], secret[32:])


async def named_keys(db: AsyncSession) -> list[tuple[str, bytes]]:
    """Each server-encrypted project's slug and the server's key its log names."""
    records = await db.execute(
        select(Project.slug, LogRecord.record)
        .join(LogRecord, LogRecord.project_id == Project.id)
        .where(LogRecord.type == "escrow")
        .order_by(Project.slug)
    )
    return [(slug, decode_record(record).bytes_field("x25519")) for slug, record in records]


async def closed_projects(db: AsyncSession, settings: Settings) -> list[str]:
    """The slugs of the server-encrypted projects whose log names another key than the server's: it
    can open none of their data, give their members no identity and sign nothing in them. Empty is
    what every start-up, and every copy of the key, should find."""
    held = public_key(settings)
    return [slug for slug, key in await named_keys(db) if key != held]


async def report_closed(sessions: async_sessionmaker[AsyncSession], settings: Settings) -> None:
    """At start-up, so that a wrong or missing secret is found before anybody signs in. The API
    still starts: end-to-end encrypted projects work, and nothing is written with a wrong key."""
    try:
        async with sessions() as db:
            closed = await closed_projects(db, settings)
    except SQLAlchemyError:
        logger.warning("The key of the server-encrypted projects was not checked", exc_info=True)
        return
    if closed:
        logger.error(
            "The server does not hold the key of its server-encrypted projects "
            "(YGG_OPEN_PROJECTS_KEY, deploy/secrets/open_projects_key): put the right one back",
            extra={"projects": closed},
        )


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


async def _current_key(
    db: AsyncSession, settings: Settings, project: Project, state: LogState
) -> bytes:
    """The private key of an open project's current epoch, opened from its escrow wrap."""
    sealed = await db.scalar(
        select(KeyEpoch.escrow).where(
            KeyEpoch.project_id == project.id, KeyEpoch.epoch == project.epoch
        )
    )
    if sealed is None:
        raise ProblemError(409, "escrow-key-missing", "This epoch has no escrow wrap.")
    return open_key(
        _held_key(settings, state),
        sealed,
        purpose="bound-epoch-key",
        subject_id=str(project.id),
        epoch=project.epoch,
        root=state.root,
    )


async def _store_wrap(
    db: AsyncSession, project: Project, recipient_id: uuid.UUID, wrapped: bytes
) -> None:
    # Two requests may issue it at once: the later one's wrap, as good, replaces the first.
    await db.execute(
        insert(KeyWrap)
        .values(project_id=project.id, recipient_id=recipient_id, epoch=project.epoch, key=wrapped)
        .on_conflict_do_update(
            index_elements=[KeyWrap.project_id, KeyWrap.recipient_id, KeyWrap.epoch],
            set_={"key": wrapped},
        )
    )


async def issue_wrap(
    db: AsyncSession,
    settings: Settings,
    project: Project,
    state: LogState,
    membership: Membership,
    user: User,
) -> bool:
    """Wrap the current epoch key of an open project to a member from its escrow, if the log binds
    the X25519 key the membership goes by (purpose `epoch-key`, as an admin's client wraps it).
    False for an end-to-end encrypted project, or keys the log does not bind."""
    if state.escrow is None or project.epoch == 0:
        return False
    member = state.members.get(str(user.id))
    keys = membership.keys_of(user)
    if member is None or keys is None or member.x25519 != keys[0]:
        return False
    await _store_wrap(
        db, project, user.id, await wrap_to(db, settings, project, state, member.x25519)
    )
    return True


async def wrap_to(
    db: AsyncSession, settings: Settings, project: Project, state: LogState, x25519: bytes
) -> bytes:
    """The current epoch key of an open project sealed to ``x25519``, as a member's wrap is."""
    key = await _current_key(db, settings, project, state)
    return seal_key(
        x25519, key, purpose="epoch-key", subject_id=str(project.id), epoch=project.epoch
    )


async def share_with_processors(
    db: AsyncSession, settings: Settings, project: Project, state: LogState
) -> list[uuid.UUID]:
    """Wrap the current epoch key of an open project to every active processor the log gives full
    access and that holds no wrap of it (purpose `bound-epoch-key`, as an admin's client wraps
    it). Returns those it wrapped the key to: none in an end-to-end encrypted project."""
    if state.escrow is None or project.epoch == 0:
        return []
    full = {
        uuid.UUID(processor_id): entry
        for processor_id, entry in state.processors.items()
        if entry.active and entry.access == "full-project"
    }
    holding = set(
        await db.scalars(
            select(KeyWrap.recipient_id).where(
                KeyWrap.project_id == project.id,
                KeyWrap.epoch == project.epoch,
                KeyWrap.recipient_id.in_(full),
            )
        )
    )
    waiting = sorted(set(full) - holding)
    if not waiting:
        return []
    key = await _current_key(db, settings, project, state)
    for processor_id in waiting:
        wrapped = seal_key(
            full[processor_id].x25519,
            key,
            purpose="bound-epoch-key",
            subject_id=str(project.id),
            epoch=project.epoch,
            root=state.root,
        )
        await _store_wrap(db, project, processor_id, wrapped)
    return waiting
