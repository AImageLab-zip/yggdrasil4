"""Accounts: email normalization, lookup and creation, and ``GET /v1/me``."""

import re
import uuid
from datetime import datetime
from email.utils import parseaddr
from typing import Annotated

from pydantic import AfterValidator
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.auth.models import User
from ygg_api.i18n import Locale, pick
from ygg_api.schema import ApiModel

# A strict subset of RFC 5322's addr-spec (review finding L13): a dot-atom local part and a host
# name of at least two labels. No comments, display names, quoted strings, lists or domain
# literals, so one mailbox has one spelling (apart from subaddresses, see `mailbox_key`) and the
# stored address is where mail goes. Matched after lower-casing.
_ATEXT = r"[a-z0-9!#$%&'*+/=?^_`{|}~-]"
_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_EMAIL = re.compile(rf"(?P<local>{_ATEXT}+(?:\.{_ATEXT}+)*)@(?P<domain>{_LABEL}(?:\.{_LABEL})+)")
MAX_EMAIL_LENGTH = 254
MAX_LOCAL_LENGTH = 64


def normalize_email(value: str) -> str:
    """Trim and lower-case; reject anything but a plain ``local@domain`` address.

    The whole address is lower-cased, not only the domain: mail servers treat local parts
    case-insensitively in practice, and two spellings of one mailbox would be two accounts and
    two subjects of the rate limits.
    """
    email = value.strip().lower()
    match = _EMAIL.fullmatch(email)
    if (
        match is None
        or len(email) > MAX_EMAIL_LENGTH
        or len(match["local"]) > MAX_LOCAL_LENGTH
        or match["domain"].rsplit(".", 1)[1].isdigit()
        # The standard library's parser must read the same single address back.
        or parseaddr(email, strict=True) != ("", email)
    ):
        raise ValueError("Not an email address")
    return email


def mailbox_key(email: str) -> str:
    """The mailbox a normalized address reaches, for per-address limits: subaddresses
    (``name+tag@domain``) count as their base address."""
    local, domain = email.rsplit("@", 1)
    base = local.split("+", 1)[0]
    return f"{base or local}@{domain}"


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
    locale: Locale | None = None
    """The interface and email language the account chose (WP-80); null: the browser's."""
    keys_replaced_at: datetime | None = None
    """When the account's keys were replaced (started over elsewhere, or reset by an operator)
    since this session began: the app shows a notice. Null otherwise, and in the session that
    started over."""

    @classmethod
    def of(
        cls,
        user: User,
        *,
        passkey_required: bool,
        session_id: uuid.UUID | None = None,
        session_started: datetime | None = None,
    ) -> Me:
        replaced = user.keys_replaced_at
        if (
            replaced is None
            or session_started is None
            or replaced <= session_started
            or user.keys_replaced_session == session_id
        ):
            replaced = None
        return cls(
            id=user.id,
            email=user.email,
            is_superadmin=user.is_superadmin,
            passkey_required=passkey_required,
            has_keys=user.x25519_public is not None,
            key_generation=user.key_generation,
            keys_replaced_at=replaced,
            locale=pick(user.locale) if user.locale else None,
        )
