"""Email one-time codes: ``POST /v1/auth/otp`` and ``POST /v1/auth/otp/verify``.

A code is 6 digits, valid ``otp_ttl_seconds``, single use and burnt after ``otp_max_attempts``
wrong guesses. Only HMAC-SHA256(pepper, purpose, email, code) is stored. Requesting a code
answers 202 whatever the address, and sign-in codes go only to existing accounts.

Purpose ``verify-email`` proves control of an address that may have no account (project
requests): a correct code yields a single-use verification token, redeemed with
``redeem_email_verification``.

The email job carries the code encrypted under a key derived from the pepper, so the job
table is no weaker than the hashed codes.
"""

import base64
import hashlib
import hmac
import logging
import os
import secrets
import uuid
from datetime import datetime, timedelta
from typing import Annotated, Literal

import procrastinate
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import APIRouter, Request, Response
from pydantic import Field, StringConstraints
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import jobs, mail
from ygg_api.auth import ratelimit
from ygg_api.auth.models import OtpChallenge, OtpPurpose, SignInMethod, User, UserStatus
from ygg_api.auth.sessions import (
    AppSettings,
    client_ip,
    new_token,
    now,
    start_session,
    token_hash,
    user_has_passkey,
)
from ygg_api.auth.users import Email, Me
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.schema import ApiModel
from ygg_api.settings import Settings, get_settings

EMAIL_VERIFICATION_TTL = timedelta(hours=1)

router = APIRouter(prefix="/auth/otp", tags=["auth"])
logger = logging.getLogger(__name__)


def _key(settings: Settings, label: str) -> bytes:
    return hmac.digest(settings.auth_pepper.get_secret_value().encode(), label.encode(), "sha256")


def code_hash(settings: Settings, purpose: OtpPurpose, email: str, code: str) -> bytes:
    return hmac.digest(
        _key(settings, "otp-code"), f"{purpose}\0{email}\0{code}".encode(), hashlib.sha256
    )


def _mail_aad(to: str, purpose: str) -> bytes:
    return f"{to}\0{purpose}".encode()


def seal_code(settings: Settings, to: str, purpose: OtpPurpose, code: str) -> str:
    nonce = os.urandom(12)
    sealed = AESGCM(_key(settings, "otp-mail")).encrypt(
        nonce, code.encode(), _mail_aad(to, purpose)
    )
    return base64.b64encode(nonce + sealed).decode()


def open_code(settings: Settings, to: str, purpose: str, sealed: str) -> str:
    raw = base64.b64decode(sealed)
    code = AESGCM(_key(settings, "otp-mail")).decrypt(raw[:12], raw[12:], _mail_aad(to, purpose))
    return code.decode()


_WORDING = {
    OtpPurpose.SIGN_IN: ("Yggdrasil sign-in code", "sign-in code", "sign in"),
    OtpPurpose.VERIFY_EMAIL: (
        "Yggdrasil verification code",
        "email verification code",
        "verify this address",
    ),
}


@jobs.app.task(
    name="auth.send_otp_email",
    retry=procrastinate.RetryStrategy(max_attempts=4, wait=15),
)
async def send_otp_email(to: str, purpose: str, sealed_code: str) -> None:
    settings = get_settings()
    code = open_code(settings, to, purpose, sealed_code)
    subject, noun, action = _WORDING[OtpPurpose(purpose)]
    minutes = settings.otp_ttl_seconds // 60
    text = (
        f"Your {noun} is\n\n    {code}\n\n"
        f"It expires in {minutes} minutes. If you did not try to {action}, ignore this email.\n"
    )
    html = (
        f"<p>Your {noun} is</p>"
        f'<p style="font-size:24px;font-family:monospace;letter-spacing:4px">'
        f"<strong>{code}</strong></p>"
        f"<p>It expires in {minutes} minutes. "
        f"If you did not try to {action}, ignore this email.</p>"
    )
    await mail.send(settings, mail.message(settings, to=to, subject=subject, text=text, html=html))
    logger.info("Code email sent", extra={"purpose": purpose})


class OtpRequest(ApiModel):
    email: Email
    purpose: OtpPurpose


Code = Annotated[str, StringConstraints(pattern=r"^[0-9]{6}$")]


class OtpVerify(ApiModel):
    email: Email
    purpose: OtpPurpose
    code: Code


class SignedInResult(ApiModel):
    purpose: Literal["sign-in"]
    user: Me


class EmailVerifiedResult(ApiModel):
    purpose: Literal["verify-email"]
    verification_token: str
    """Single-use proof that the address was verified; pass it to the request that needs it."""
    expires_at: datetime


OtpResult = Annotated[SignedInResult | EmailVerifiedResult, Field(discriminator="purpose")]


def require_requests_open(settings: Settings) -> None:
    """Refuse when the instance takes no project requests (``YGG_PROJECT_REQUESTS``)."""
    if not settings.project_requests:
        raise ProblemError(404, "requests-closed", "This instance takes no project requests.")


@router.post("", status_code=202, response_class=Response)
async def request_code(
    body: OtpRequest, request: Request, db: Session, settings: AppSettings
) -> Response:
    """Email a code. The answer is the same whether or not a code was sent."""
    if body.purpose is OtpPurpose.VERIFY_EMAIL:
        # Addresses are verified only for project requests.
        require_requests_open(settings)
    await ratelimit.hit(
        db, settings, "otp-request-ip", client_ip(request), settings.auth_requests_per_ip
    )
    await ratelimit.hit(db, settings, "otp-email", body.email, settings.otp_requests_per_email)

    if body.purpose is OtpPurpose.VERIFY_EMAIL or await _has_account(db, body.email):
        timestamp = now()
        # A new code replaces any earlier one for the same address and purpose.
        await db.execute(
            update(OtpChallenge)
            .where(
                OtpChallenge.email == body.email,
                OtpChallenge.purpose == body.purpose,
                OtpChallenge.used_at.is_(None),
            )
            .values(used_at=timestamp)
        )
        code = f"{secrets.randbelow(1_000_000):06d}"
        db.add(
            OtpChallenge(
                id=uuid.uuid7(),
                email=body.email,
                purpose=body.purpose,
                code_hash=code_hash(settings, body.purpose, body.email, code),
                expires_at=timestamp + timedelta(seconds=settings.otp_ttl_seconds),
            )
        )
        await jobs.defer(
            db,
            send_otp_email,
            to=body.email,
            purpose=body.purpose.value,
            sealed_code=seal_code(settings, body.email, body.purpose, code),
        )
    await db.commit()
    return Response(status_code=202)


async def _has_account(db: AsyncSession, email: str) -> bool:
    return await db.scalar(select(User.id).where(User.email == email)) is not None


@router.post("/verify")
async def verify_code(
    body: OtpVerify, request: Request, response: Response, db: Session, settings: AppSettings
) -> OtpResult:
    """Check a code. Sign-in codes open a session; verify-email codes yield a token."""
    await ratelimit.hit(
        db, settings, "otp-verify-ip", client_ip(request), settings.auth_requests_per_ip
    )
    timestamp = now()
    challenge = await db.scalar(
        select(OtpChallenge)
        .where(
            OtpChallenge.email == body.email,
            OtpChallenge.purpose == body.purpose,
            OtpChallenge.used_at.is_(None),
            OtpChallenge.expires_at > timestamp,
        )
        .order_by(OtpChallenge.id.desc())
        .limit(1)
        .with_for_update()
    )
    expected = code_hash(settings, body.purpose, body.email, body.code)
    if challenge is None or not hmac.compare_digest(challenge.code_hash, expected):
        if challenge is not None:
            challenge.attempts += 1
            if challenge.attempts >= settings.otp_max_attempts:
                challenge.used_at = timestamp
        await db.commit()
        raise _invalid_code()
    challenge.used_at = timestamp

    if body.purpose is OtpPurpose.VERIFY_EMAIL:
        token = new_token()
        challenge.grant_hash = token_hash(token)
        challenge.grant_expires_at = timestamp + EMAIL_VERIFICATION_TTL
        await db.commit()
        return EmailVerifiedResult(
            purpose="verify-email",
            verification_token=token,
            expires_at=challenge.grant_expires_at,
        )

    user = await db.scalar(select(User).where(User.email == body.email))
    refusal = await _sign_in_refusal(db, user)
    if refusal is not None or user is None:
        await db.commit()  # the code is spent either way
        raise refusal or _invalid_code()
    me = await start_session(db, request, response, user, SignInMethod.OTP, settings)
    await db.commit()
    return SignedInResult(purpose="sign-in", user=me)


def _invalid_code() -> ProblemError:
    return ProblemError(400, "otp-invalid", "The code is wrong, expired or already used.")


async def _sign_in_refusal(db: AsyncSession, user: User | None) -> ProblemError | None:
    if user is None:
        return _invalid_code()
    if user.status is UserStatus.SUSPENDED:
        return ProblemError(403, "account-suspended", "This account is suspended.")
    if user.is_superadmin and await user_has_passkey(db, user.id):
        return ProblemError(403, "passkey-required", "Superadmins sign in with their passkey.")
    return None


async def redeem_email_verification(db: AsyncSession, token: str) -> str | None:
    """The address a verify-email token proves, or None. The token is spent; caller commits."""
    challenge = await db.scalar(
        select(OtpChallenge)
        .where(
            OtpChallenge.grant_hash == token_hash(token),
            OtpChallenge.grant_expires_at > now(),
        )
        .with_for_update()
    )
    if challenge is None:
        return None
    challenge.grant_hash = None
    return challenge.email
