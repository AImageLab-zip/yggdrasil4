"""Members' identities in server-encrypted projects, which the server holds (spec §8).

Every annotation, job and record in a project's log is signed by a member, and the project's key is
wrapped to one. In an end-to-end encrypted project those are keys only that person's browsers hold,
opened with their data password. In a server-encrypted one the server could always read everything
and, as an admin of the log, bind any keys: there it derives an identity for each member itself
(``escrow.member_identity``), binds it in the log, and hands it to the member's own signed-in
browser. So nobody there needs keys, a data password, or another device's approval, and a signature
says what the server states: that this member wrote it.

**The identity is handed out** only to the member's own session, sealed to a key their browser's
crypto worker made for this one answer, so that nothing between the two holds it: not the page, a
log or a cache. It is the member's identity in that project and nowhere else.

**Replaced.** An operator's reset of a person's second sign-in step means that somebody else may
have been given their identities: the next one takes the place of each at once (``server.renew``).
What the earlier one signed keeps verifying; the server takes nothing new signed with it
(``server.signing_state``).

**Moving.** A member who still goes by the account's keys moves the first time their updated app
asks. What they signed before keeps verifying (the log retires keys), jobs and releases that wait
are vouched for by the server or keep their former admin's signature (specs/ygg1 1.14, 1.15), the
project's key stays the same, and apps that have not updated go on with the account's keys
(``epochs.get_wrap``). An **admin** moves once their second sign-in step stands in for the data
password (``policy.takes_held_identity`` says why); until then their app is told to use the
account's keys (`null`), as in every end-to-end encrypted project.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.auth import assurance, keys
from ygg_api.auth.models import Session as SessionRow
from ygg_api.auth.models import User
from ygg_api.auth.sessions import AppSettings, CurrentAuth
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.projects import escrow, log, server
from ygg_api.projects.authz import Permission, Role, require
from ygg_api.projects.models import Membership, MembershipState
from ygg_api.schema import ApiModel, Base64Bytes, byte_length
from yggdrasil_processor.crypto import seal_key

router = APIRouter(prefix="/projects/{project_id}", tags=["keys"])

ENCRYPTION_KEY = "member-encryption-key"
SIGNING_KEY = "member-signing-key"
"""The HPKE purposes of the two halves (specs/ygg1 §6.1)."""


class IdentityRequest(ApiModel):
    recipient: Annotated[Base64Bytes, byte_length(32, 32)]
    """An X25519 key the caller's crypto worker made for this answer."""
    keys_proof: Annotated[Base64Bytes, byte_length(64, 64)] | None = None
    """The account's identity's signature of its stored keys, unchanged (specs/ygg1 §11.5), sent
    when they are unlocked: that more than the mailbox is behind this session."""


class HeldIdentity(ApiModel):
    """The caller's identity in this project (specs/ygg1 §10), each half sealed to `recipient`."""

    epoch: int
    """The project's current epoch, which the seals bind."""
    x25519: Base64Bytes
    """The X25519 private key (purpose `member-encryption-key`)."""
    ed25519: Base64Bytes
    """The Ed25519 seed (purpose `member-signing-key`)."""


def _key_missing() -> ProblemError:
    """The server runs with another secret than the one the project was made with: never a reason to
    ask the member for keys of their own."""
    return ProblemError(
        409,
        "escrow-key-missing",
        "The server does not hold the key it gave this project's members their identities from "
        "(YGG_OPEN_PROJECTS_KEY).",
    )


async def _let_in(
    db: AsyncSession, settings: AppSettings, user: User, project_id: uuid.UUID
) -> None:
    """An invitee who opens the project's address before their projects page."""
    waiting = await db.scalar(
        select(Membership.state).where(
            Membership.project_id == project_id,
            Membership.user_id == user.id,
            Membership.state.in_((MembershipState.INVITED, MembershipState.AWAITING_KEY)),
        )
    )
    if waiting is not None and await server.admit_me(db, settings, user):
        await db.commit()


@router.post("/identity")
async def get_identity(
    project_id: uuid.UUID,
    body: IdentityRequest,
    auth: CurrentAuth,
    settings: AppSettings,
    db: Session,
) -> HeldIdentity | None:
    """The identity the server holds for the caller in a server-encrypted project; one who still
    goes by their account's keys moves to it here. `null`, an ordinary answer, where the account's
    own keys are used: an end-to-end encrypted project always, a server-encrypted one while the
    caller is an admin of it without a second sign-in step, or until an admin's app has made the
    server an admin of its log. An admin whose session has not passed their second step is asked for
    it (403 `second-step-required`)."""
    await _let_in(db, settings, auth.user, project_id)
    access = await require(db, auth.user, Permission.PROJECT_READ, project_id, lock=True)
    project = access.project
    membership = await db.get_one(
        Membership, (project.id, auth.user.id), with_for_update=True, populate_existing=True
    )
    state = await log.log_state(db, project.id)
    if state is not None and server.lacks_key(settings, state):
        raise _key_missing()
    if state is None or not server.is_admin(settings, state):
        return None
    user = await db.get_one(User, auth.user.id, with_for_update=True, populate_existing=True)
    if membership.role == Role.ADMIN and not await _admits(
        db, user, auth.session, membership, body.keys_proof
    ):
        return None
    if membership.held_ed25519 is None or membership.held_stale(user):
        state = await server.move(db, settings, project, state, membership, user)
    identity = escrow.member_identity(settings, membership)
    if identity is None or (identity.x25519, identity.ed25519) != membership.keys_of(user):
        raise _key_missing()
    sealed = {
        purpose: seal_key(
            body.recipient, key, purpose=purpose, subject_id=str(project.id), epoch=project.epoch
        )
        for purpose, key in (
            (ENCRYPTION_KEY, identity.x25519_private),
            (SIGNING_KEY, identity.ed25519_seed),
        )
    }
    await db.commit()
    return HeldIdentity(
        epoch=project.epoch, x25519=sealed[ENCRYPTION_KEY], ed25519=sealed[SIGNING_KEY]
    )


async def _admits(
    db: AsyncSession,
    user: User,
    session: SessionRow,
    membership: Membership,
    proof: bytes | None,
) -> bool:
    """What an admin shows before they get their identity: with a second step, that this session
    passed it, or that their keys are unlocked in it; without one, nothing more than their
    session if they never had keys here (they have until `second_step_due` to turn it on), else
    their own keys, by going on with them (False). A step nobody vouches for moves nobody
    (``POST /v1/me/second-step/prove`` makes it vouch).

    Whoever goes by an identity already gets it with an unproven step too, their time over or not:
    it opens what the mailbox opens for any other member, so that their own work goes on, and what
    only admins do is refused by the server whatever signs it (``authz.held_back``)."""
    proven = proof is not None and user.keys_vouched and await keys.proves(db, user, proof)
    if membership.held_ed25519 is None and not assurance.has_proven_step(user):
        return False
    if user.second_step_at is not None and session.second_step_at is None and not proven:
        raise ProblemError(
            403, "second-step-required", "Confirm it is you with your second sign-in step."
        )
    return True
