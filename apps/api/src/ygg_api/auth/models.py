"""Tables of accounts, sign-in and sessions.

Every column here is account data, not project data; spec §4 lists what is plaintext. The key
bundle and its slots are ciphertext only the user's own secrets open (specs/ygg1 §11).
"""

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    ARRAY,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    LargeBinary,
    String,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from ygg_api.db import Base, IdMixin, TimestampMixin


def _enum[E: StrEnum](cls: type[E]) -> Enum:
    """A text column holding the enum's values; pair it with ``_one_of``."""
    return Enum(
        cls,
        native_enum=False,
        create_constraint=False,
        length=max(len(m.value) for m in cls),
        values_callable=lambda members: [m.value for m in members],
    )


def _one_of(column: str, cls: type[StrEnum]) -> CheckConstraint:
    values = ", ".join(f"'{m.value}'" for m in cls)
    return CheckConstraint(f"{column} IN ({values})", name=column)


class UserStatus(StrEnum):
    ACTIVE = "active"
    SUSPENDED = "suspended"


class SlotKind(StrEnum):
    RECOVERY = "recovery"
    PASSKEY_PRF = "passkey-prf"
    DEVICE = "device"


class OtpPurpose(StrEnum):
    SIGN_IN = "sign-in"
    VERIFY_EMAIL = "verify-email"


class SignInMethod(StrEnum):
    OTP = "otp"
    PASSKEY = "passkey"


class CeremonyKind(StrEnum):
    REGISTER = "register"
    AUTHENTICATE = "authenticate"


def _ts(*, nullable: bool = False) -> Any:
    return mapped_column(DateTime(timezone=True), nullable=nullable)


class User(IdMixin, TimestampMixin, Base):
    __tablename__ = "users"
    __table_args__ = (
        _one_of("status", UserStatus),
        CheckConstraint(
            "(x25519_public IS NULL) = (ed25519_public IS NULL) "
            "AND (x25519_public IS NULL) = (key_bundle IS NULL)",
            name="identity_complete",
        ),
    )

    email: Mapped[str] = mapped_column(String(254), unique=True)
    """Normalized (trimmed, lowercase)."""
    status: Mapped[UserStatus] = mapped_column(_enum(UserStatus), default=UserStatus.ACTIVE)
    is_superadmin: Mapped[bool] = mapped_column(default=False)
    last_sign_in_at: Mapped[datetime | None] = _ts(nullable=True)

    # Public identity (specs/ygg1 §10) and key bundle (§11): all null until the client sets them.
    x25519_public: Mapped[bytes | None] = mapped_column(LargeBinary)
    ed25519_public: Mapped[bytes | None] = mapped_column(LargeBinary)
    key_bundle: Mapped[bytes | None] = mapped_column(LargeBinary)
    key_generation: Mapped[int] = mapped_column(default=0)
    """How many identities this account has had; an identity reset clears the keys and the
    next identity increments it."""
    keys_updated_at: Mapped[datetime | None] = _ts(nullable=True)


class KeySlot(Base):
    """One way to open the key bundle (specs/ygg1 §11.2)."""

    __tablename__ = "key_slots"
    __table_args__ = (_one_of("kind", SlotKind),)

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    """The client's slot ID, bound into `wrapped`."""
    kind: Mapped[SlotKind] = mapped_column(_enum(SlotKind))
    wrapped: Mapped[bytes] = mapped_column(LargeBinary)
    credential_id: Mapped[bytes | None] = mapped_column(LargeBinary)
    """Raw WebAuthn credential ID of a passkey-prf slot."""


class OtpChallenge(IdMixin, Base):
    """An emailed code. Only its HMAC is stored."""

    __tablename__ = "otp_challenges"
    __table_args__ = (
        Index("ix_otp_challenges_email_purpose", "email", "purpose"),
        _one_of("purpose", OtpPurpose),
    )

    email: Mapped[str] = mapped_column(String(254))
    purpose: Mapped[OtpPurpose] = mapped_column(_enum(OtpPurpose))
    code_hash: Mapped[bytes] = mapped_column(LargeBinary)
    attempts: Mapped[int] = mapped_column(default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = _ts()
    used_at: Mapped[datetime | None] = _ts(nullable=True)
    """Set when the code is accepted, burnt by too many attempts, or replaced by a new one."""
    grant_hash: Mapped[bytes | None] = mapped_column(LargeBinary, unique=True)
    """Hash of the single-use token proving a verified email (purpose verify-email)."""
    grant_expires_at: Mapped[datetime | None] = _ts(nullable=True)


class RateLimitCounter(Base):
    """Requests per subject (an email or IP, keyed by HMAC) in one fixed window."""

    __tablename__ = "rate_limit_counters"

    bucket: Mapped[bytes] = mapped_column(LargeBinary, primary_key=True)
    window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True), primary_key=True)
    count: Mapped[int]


class Session(IdMixin, Base):
    """A signed-in device: a rotating refresh token and the access tokens issued from it."""

    __tablename__ = "sessions"
    __table_args__ = (_one_of("method", SignInMethod),)

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    method: Mapped[SignInMethod] = mapped_column(_enum(SignInMethod))
    refresh_hash: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    previous_refresh_hash: Mapped[bytes | None] = mapped_column(LargeBinary, index=True)
    rotated_at: Mapped[datetime | None] = _ts(nullable=True)
    expires_at: Mapped[datetime] = _ts()
    """Idle deadline, pushed back by every refresh."""
    user_agent: Mapped[str | None] = mapped_column(String(512))
    ip_prefix: Mapped[str | None] = mapped_column(String(64))
    """The client network (IPv4 /24, IPv6 /48), never the full address."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_seen_at: Mapped[datetime] = _ts()
    revoked_at: Mapped[datetime | None] = _ts(nullable=True)


class AccessToken(Base):
    __tablename__ = "access_tokens"

    token_hash: Mapped[bytes] = mapped_column(LargeBinary, primary_key=True)
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("sessions.id", ondelete="CASCADE"), index=True
    )
    expires_at: Mapped[datetime] = _ts()


class Passkey(IdMixin, Base):
    """A WebAuthn credential (discoverable, user-verifying)."""

    __tablename__ = "passkeys"

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    credential_id: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    public_key: Mapped[bytes] = mapped_column(LargeBinary)
    """COSE public key."""
    sign_count: Mapped[int]
    transports: Mapped[list[str]] = mapped_column(ARRAY(String(32)))
    aaguid: Mapped[str] = mapped_column(String(36))
    backed_up: Mapped[bool]
    prf: Mapped[bool]
    """The browser reported PRF support at registration (the key-unlock extension)."""
    name: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_used_at: Mapped[datetime | None] = _ts(nullable=True)


class WebAuthnChallenge(IdMixin, Base):
    """A pending ceremony; consumed by its verification."""

    __tablename__ = "webauthn_challenges"
    __table_args__ = (_one_of("kind", CeremonyKind),)

    kind: Mapped[CeremonyKind] = mapped_column(_enum(CeremonyKind))
    challenge: Mapped[bytes] = mapped_column(LargeBinary)
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    """The registering user; null for sign-in, where the credential names the user."""
    expires_at: Mapped[datetime] = _ts()
