"""Accounts: email normalization, lookup and creation, and ``GET /v1/me``."""

import re
import uuid
from typing import Annotated

from pydantic import AfterValidator
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.auth.models import User
from ygg_api.schema import ApiModel

_EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s.]+")
MAX_EMAIL_LENGTH = 254


def normalize_email(value: str) -> str:
    """Trim and lowercase; reject what is clearly not an address."""
    email = value.strip().lower()
    if len(email) > MAX_EMAIL_LENGTH or not _EMAIL.fullmatch(email):
        raise ValueError("Not an email address")
    return email


Email = Annotated[str, AfterValidator(normalize_email)]
"""An email address in request bodies, normalized."""


async def find_user(db: AsyncSession, email: str) -> User | None:
    return await db.scalar(select(User).where(User.email == normalize_email(email)))


async def get_or_create_user(db: AsyncSession, email: str) -> User:
    """The account for ``email``, created active if missing. The caller commits."""
    email = normalize_email(email)
    await db.execute(
        insert(User)
        .values(id=uuid.uuid7(), email=email)
        .on_conflict_do_nothing(index_elements=[User.email])
    )
    user = await db.scalar(select(User).where(User.email == email))
    if user is None:  # pragma: no cover - the insert above guarantees a row
        raise RuntimeError("User row missing after insert")
    return user


class Me(ApiModel):
    """The signed-in account."""

    id: uuid.UUID
    email: str
    is_superadmin: bool
    passkey_required: bool
    """The session may only register a passkey: a superadmin signed in without one."""
    has_keys: bool
    """The identity keys and key bundle are set."""
    key_generation: int
    """Identities this account has had; it grows when keys are set after a reset."""

    @classmethod
    def of(cls, user: User, *, passkey_required: bool) -> Me:
        return cls(
            id=user.id,
            email=user.email,
            is_superadmin=user.is_superadmin,
            passkey_required=passkey_required,
            has_keys=user.x25519_public is not None,
            key_generation=user.key_generation,
        )
