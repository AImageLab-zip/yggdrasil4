"""Identity public keys and the key bundle (specs/ygg1 §10 and §11), opaque to the server.

``PUT /v1/me/keys`` sets the identity once, which moves the account's pending invitations to
`awaiting_key`. Later calls must carry the same public keys and may replace the bundle and its
slots (adding or removing a way to unlock). A new identity needs an identity reset first
(``reset_identity``), which clears the keys; project admins then re-share each project key to
the new identity once they have compared safety codes with the person.
"""

import hashlib
import uuid
from datetime import datetime
from typing import Annotated, Self

from fastapi import APIRouter
from pydantic import Field, model_validator
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ygg_api import audit
from ygg_api.auth.models import KeySlot, SlotKind, User
from ygg_api.auth.sessions import CurrentAuth, now
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.projects.models import Membership, MembershipState
from ygg_api.schema import UUID7, ApiModel, Base64Bytes, byte_length

MAX_SLOTS = 16

me_router = APIRouter(prefix="/me/keys", tags=["me"])
users_router = APIRouter(prefix="/users", tags=["users"])


PublicKey = Annotated[Base64Bytes, byte_length(32, 32)]


class Slot(ApiModel):
    id: UUID7
    """Slot ID chosen by the client and bound into `wrapped`."""
    kind: SlotKind
    wrapped: Annotated[Base64Bytes, byte_length(1, 1024)]
    credential_id: Annotated[Base64Bytes, byte_length(1, 1023)] | None = None
    """Raw WebAuthn credential ID; required for, and only for, `passkey-prf` slots."""

    @model_validator(mode="after")
    def _credential_matches_kind(self) -> Self:
        if (self.kind is SlotKind.PASSKEY_PRF) != (self.credential_id is not None):
            raise ValueError("credentialId is required for passkey-prf slots and only for them")
        return self


class Keys(ApiModel):
    """The account's public identity and its key bundle."""

    x25519: PublicKey
    ed25519: PublicKey
    bundle: Annotated[Base64Bytes, byte_length(1, 4096)]
    """The identity secret sealed under the bundle key (a `key-bundle` small object)."""
    slots: Annotated[list[Slot], Field(min_length=1, max_length=MAX_SLOTS)]

    @model_validator(mode="after")
    def _unique_slots(self) -> Self:
        if len({slot.id for slot in self.slots}) != len(self.slots):
            raise ValueError("Slot IDs must be unique")
        return self


class KeysIn(Keys):
    previous: datetime | None = None
    """`updatedAt` of the stored keys this change was made from. When given and the keys have
    changed since (another tab or device saved first), nothing is stored: 409 `keys-changed`,
    and the client starts again from the latest keys. Omitted on first-time setup."""


class StoredKeys(Keys):
    key_generation: int
    updated_at: datetime


class PublicKeys(ApiModel):
    user_id: uuid.UUID
    x25519: Base64Bytes
    ed25519: Base64Bytes
    fingerprint: str
    """Lowercase hex SHA-256 of `x25519 ‖ ed25519`: changes whenever the identity does."""
    key_generation: int


def fingerprint(x25519: bytes, ed25519: bytes) -> str:
    return hashlib.sha256(x25519 + ed25519).hexdigest()


async def reset_identity(db: AsyncSession, user: User, *, actor_id: uuid.UUID | None) -> None:
    """Clear the account's identity and key bundle, for a person who lost every way to unlock.

    Their active memberships wait for a project admin to share the key again (`awaiting_key`);
    the next ``PUT /v1/me/keys`` sets a new identity. The reset is audited in the instance
    chain and in the chain of every project whose membership now waits, so its admins see why.
    Sessions are kept: signing in still works, unlocking does not. The caller commits.
    """
    user.x25519_public = None
    user.ed25519_public = None
    user.key_bundle = None
    user.keys_updated_at = now()
    await db.execute(delete(KeySlot).where(KeySlot.user_id == user.id))
    waiting = await db.scalars(
        update(Membership)
        .where(Membership.user_id == user.id, Membership.state == MembershipState.ACTIVE)
        .values(state=MembershipState.AWAITING_KEY)
        .returning(Membership.project_id)
    )
    # Chains are locked in one order (projects by ID, then the instance), so concurrent resets
    # cannot deadlock.
    for project_id in sorted(waiting):
        await audit.append(
            db,
            audit.AuditAction.USER_IDENTITY_RESET,
            actor_id=actor_id,
            object_id=user.id,
            project_id=project_id,
        )
    await audit.append(
        db,
        audit.AuditAction.USER_IDENTITY_RESET,
        actor_id=actor_id,
        object_id=user.id,
        instance=True,
    )


@me_router.put("")
async def put_keys(body: KeysIn, auth: CurrentAuth, db: Session) -> StoredKeys:
    """Set the identity (first time), or replace the bundle and slots of the same identity."""
    user = await db.get_one(User, auth.user.id, with_for_update=True)
    if body.previous is not None and body.previous != user.keys_updated_at:
        raise ProblemError(
            409,
            "keys-changed",
            "The keys changed since this change was prepared; start again from the latest.",
        )
    if user.x25519_public is None:
        user.key_generation += 1
        # Invitations now wait for an admin to wrap the project key to these keys.
        await db.execute(
            update(Membership)
            .where(Membership.user_id == user.id, Membership.state == MembershipState.INVITED)
            .values(state=MembershipState.AWAITING_KEY)
        )
    elif (user.x25519_public, user.ed25519_public) != (body.x25519, body.ed25519):
        raise ProblemError(
            409,
            "identity-exists",
            "This account already has an identity; only its bundle and slots can change.",
        )
    user.x25519_public = body.x25519
    user.ed25519_public = body.ed25519
    user.key_bundle = body.bundle
    user.keys_updated_at = now()
    await db.execute(delete(KeySlot).where(KeySlot.user_id == user.id))
    db.add_all(
        KeySlot(
            user_id=user.id,
            id=slot.id,
            kind=slot.kind,
            wrapped=slot.wrapped,
            credential_id=slot.credential_id,
        )
        for slot in body.slots
    )
    await db.commit()
    return StoredKeys(
        **body.model_dump(exclude={"previous"}),
        key_generation=user.key_generation,
        updated_at=user.keys_updated_at,
    )


@me_router.get("")
async def get_keys(auth: CurrentAuth, db: Session) -> StoredKeys:
    """The account's identity and key bundle with all its slots."""
    user = auth.user
    if user.x25519_public is None or user.ed25519_public is None or user.key_bundle is None:
        raise ProblemError(404, "keys-not-set", "This account has no identity keys yet.")
    slots = await db.scalars(select(KeySlot).where(KeySlot.user_id == user.id).order_by(KeySlot.id))
    return StoredKeys(
        x25519=user.x25519_public,
        ed25519=user.ed25519_public,
        bundle=user.key_bundle,
        slots=[
            Slot(id=s.id, kind=s.kind, wrapped=s.wrapped, credential_id=s.credential_id)
            for s in slots
        ],
        key_generation=user.key_generation,
        updated_at=user.keys_updated_at or now(),
    )


async def _may_see_keys(db: AsyncSession, viewer_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    """The viewer is the account, or shares a project with it in which one of them is active:
    members see invitees and pending members, invitees see the members."""
    if viewer_id == user_id:
        return True
    mine = aliased(Membership)
    theirs = aliased(Membership)
    live = (MembershipState.INVITED, MembershipState.AWAITING_KEY, MembershipState.ACTIVE)
    shared = await db.scalar(
        select(mine.project_id)
        .join(theirs, theirs.project_id == mine.project_id)
        .where(
            mine.user_id == viewer_id,
            theirs.user_id == user_id,
            mine.state.in_(live),
            theirs.state.in_(live),
            or_(
                mine.state == MembershipState.ACTIVE,
                theirs.state == MembershipState.ACTIVE,
            ),
        )
        .limit(1)
    )
    return shared is not None


@users_router.get("/{user_id}/public-keys")
async def get_public_keys(user_id: uuid.UUID, auth: CurrentAuth, db: Session) -> PublicKeys:
    """Another account's public identity, for wrapping keys to it and checking safety codes.

    Only for the account itself and for people it shares a project with, where one of the two
    is an active member; anyone else gets 404.
    """
    user = await db.get(User, user_id)
    if (
        user is None
        or user.x25519_public is None
        or user.ed25519_public is None
        or not await _may_see_keys(db, auth.user.id, user_id)
    ):
        raise ProblemError(404, "not-found", "No such user, or the user has no keys yet.")
    return PublicKeys(
        user_id=user.id,
        x25519=user.x25519_public,
        ed25519=user.ed25519_public,
        fingerprint=fingerprint(user.x25519_public, user.ed25519_public),
        key_generation=user.key_generation,
    )
