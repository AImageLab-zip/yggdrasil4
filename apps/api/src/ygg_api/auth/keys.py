"""Identity public keys and the key bundle (specs/ygg1 §10 and §11), opaque to the server.

``PUT /v1/me/keys`` sets the identity once. Later calls must carry the same public keys and
may replace the bundle and its slots (adding or removing a way to unlock). A new identity
needs an identity reset first (superadmin action, WP-32), which clears the keys.
"""

import hashlib
import uuid
from datetime import datetime
from typing import Annotated, Self

from fastapi import APIRouter
from pydantic import AfterValidator, Field, model_validator
from sqlalchemy import delete, select

from ygg_api.auth.models import KeySlot, SlotKind, User
from ygg_api.auth.sessions import CurrentAuth, now
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.schema import ApiModel, Base64Bytes

MAX_SLOTS = 16

me_router = APIRouter(prefix="/me/keys", tags=["me"])
users_router = APIRouter(prefix="/users", tags=["users"])


def _length(low: int, high: int) -> AfterValidator:
    def check(value: bytes) -> bytes:
        if not low <= len(value) <= high:
            raise ValueError(f"Expected {low} to {high} bytes, got {len(value)}")
        return value

    return AfterValidator(check)


def _uuid7(value: uuid.UUID) -> uuid.UUID:
    if value.version != 7:
        raise ValueError("Expected a UUIDv7")
    return value


PublicKey = Annotated[Base64Bytes, _length(32, 32)]
UUID7 = Annotated[uuid.UUID, AfterValidator(_uuid7)]


class Slot(ApiModel):
    id: UUID7
    """Slot ID chosen by the client and bound into `wrapped`."""
    kind: SlotKind
    wrapped: Annotated[Base64Bytes, _length(1, 1024)]
    credential_id: Annotated[Base64Bytes, _length(1, 1023)] | None = None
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
    bundle: Annotated[Base64Bytes, _length(1, 4096)]
    """The identity secret sealed under the bundle key (a `key-bundle` small object)."""
    slots: Annotated[list[Slot], Field(min_length=1, max_length=MAX_SLOTS)]

    @model_validator(mode="after")
    def _unique_slots(self) -> Self:
        if len({slot.id for slot in self.slots}) != len(self.slots):
            raise ValueError("Slot IDs must be unique")
        return self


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


@me_router.put("")
async def put_keys(body: Keys, auth: CurrentAuth, db: Session) -> StoredKeys:
    """Set the identity (first time), or replace the bundle and slots of the same identity."""
    user = await db.get_one(User, auth.user.id, with_for_update=True)
    if user.x25519_public is None:
        user.key_generation += 1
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
        **body.model_dump(), key_generation=user.key_generation, updated_at=user.keys_updated_at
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


@users_router.get("/{user_id}/public-keys")
async def get_public_keys(user_id: uuid.UUID, _: CurrentAuth, db: Session) -> PublicKeys:
    """Another account's public identity, for wrapping keys to it and checking safety codes."""
    user = await db.get(User, user_id)
    if user is None or user.x25519_public is None or user.ed25519_public is None:
        raise ProblemError(404, "not-found", "No such user, or the user has no keys yet.")
    return PublicKeys(
        user_id=user.id,
        x25519=user.x25519_public,
        ed25519=user.ed25519_public,
        fingerprint=fingerprint(user.x25519_public, user.ed25519_public),
        key_generation=user.key_generation,
    )
