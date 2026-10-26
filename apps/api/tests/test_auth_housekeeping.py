import uuid
from datetime import UTC, datetime, timedelta

from conftest import create_user
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ygg_api.auth.housekeeping import cleanup
from ygg_api.auth.models import (
    AccessToken,
    OtpChallenge,
    OtpPurpose,
    RateLimitCounter,
    Session,
    SignInMethod,
    SpentProof,
)


async def test_cleanup_removes_only_expired_state(
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    user = await create_user(sessionmaker, "tidy@example.org")
    now = datetime.now(UTC)
    old, recent, future = now - timedelta(days=60), now - timedelta(hours=2), now + timedelta(1)

    def session(expires_at: datetime, revoked_at: datetime | None = None) -> Session:
        return Session(
            id=uuid.uuid7(),
            user_id=user.id,
            method=SignInMethod.OTP,
            refresh_hash=uuid.uuid4().bytes,
            expires_at=expires_at,
            revoked_at=revoked_at,
            last_seen_at=now,
        )

    def challenge(expires_at: datetime, grant_expires_at: datetime | None = None) -> OtpChallenge:
        return OtpChallenge(
            id=uuid.uuid7(),
            email=user.email,
            purpose=OtpPurpose.SIGN_IN,
            code_hash=b"x",
            expires_at=expires_at,
            grant_expires_at=grant_expires_at,
        )

    live, ended_long_ago, revoked_recently = session(future), session(old), session(future, recent)
    async with sessionmaker() as db:
        db.add_all([live, ended_long_ago, revoked_recently])
        await db.flush()
        db.add_all(
            [
                AccessToken(token_hash=b"live", session_id=live.id, expires_at=future),
                AccessToken(token_hash=b"dead", session_id=live.id, expires_at=recent),
                challenge(future),
                challenge(recent),
                challenge(recent, grant_expires_at=future),
                RateLimitCounter(bucket=b"b", window_start=now, count=1),
                RateLimitCounter(bucket=b"b", window_start=old, count=1),
                # A daily sign-up window lasts past the hourly ones.
                RateLimitCounter(bucket=b"day", window_start=now - timedelta(hours=5), count=1),
                SpentProof(digest=b"live", expires_at=future),
                SpentProof(digest=b"expired", expires_at=recent),
            ]
        )
        await db.commit()

    await cleanup.func(timestamp=0)

    async with sessionmaker() as db:
        sessions = set(await db.scalars(select(Session.id)))
        tokens = set(await db.scalars(select(AccessToken.token_hash)))
        challenges = await db.scalar(select(func.count()).select_from(OtpChallenge))
        windows = await db.scalar(select(func.count()).select_from(RateLimitCounter))
        proofs = set(await db.scalars(select(SpentProof.digest)))
    assert sessions == {live.id, revoked_recently.id}
    assert tokens == {b"live"}
    assert challenges == 2
    assert windows == 2
    assert proofs == {b"live"}
