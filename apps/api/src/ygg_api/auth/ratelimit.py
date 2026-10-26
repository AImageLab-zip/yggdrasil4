"""Fixed-window request counters in PostgreSQL.

Subjects (emails, client networks) are stored as an HMAC under the server pepper, so the table
does not list who tried to sign in.
"""

import hashlib
import hmac
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.auth.models import RateLimitCounter
from ygg_api.errors import ProblemError
from ygg_api.settings import Settings


def subject_hash(settings: Settings, kind: str, subject: str) -> bytes:
    """The keyed hash a counter, guard or tag stores in place of an email or address."""
    return hmac.digest(
        settings.auth_pepper.get_secret_value().encode(),
        f"rate-limit\0{kind}\0{subject}".encode(),
        hashlib.sha256,
    )


def _window(settings: Settings, window_seconds: int | None) -> tuple[int, int, int]:
    """The window's length, the current epoch second and the window's start."""
    window = window_seconds or settings.rate_limit_window_seconds
    epoch = int(datetime.now(UTC).timestamp())
    return window, epoch, epoch - epoch % window


def _refused(window: int, epoch: int, start: int) -> ProblemError:
    return ProblemError(
        429,
        "rate-limited",
        "Too many attempts; try again later.",
        headers={"Retry-After": str(start + window - epoch)},
    )


async def check(
    db: AsyncSession,
    settings: Settings,
    kind: str,
    subject: str,
    limit: int,
    *,
    window_seconds: int | None = None,
) -> None:
    """Answer 429 if ``subject`` already used up ``limit`` this window, counting nothing: for
    limits that only failures consume, checked before the attempt is judged, so that a refused
    client learns nothing from its next attempt (not even whether it was right)."""
    window, epoch, start = _window(settings, window_seconds)
    count = await db.scalar(
        select(RateLimitCounter.count).where(
            RateLimitCounter.bucket == subject_hash(settings, kind, subject),
            RateLimitCounter.window_start == datetime.fromtimestamp(start, UTC),
        )
    )
    if count is not None and count >= limit:
        raise _refused(window, epoch, start)


async def hit(
    db: AsyncSession,
    settings: Settings,
    kind: str,
    subject: str,
    limit: int,
    *,
    window_seconds: int | None = None,
    amount: int = 1,
) -> None:
    """Count one request by ``subject`` (``amount`` of them); answer 429 once the count exceeds
    ``limit`` this window (``rate_limit_window_seconds`` unless ``window_seconds`` is given).

    The count is written in the caller's transaction, so the caller must commit it.
    """
    window, epoch, start = _window(settings, window_seconds)
    bucket = subject_hash(settings, kind, subject)
    statement = (
        insert(RateLimitCounter)
        .values(bucket=bucket, window_start=datetime.fromtimestamp(start, UTC), count=amount)
        .on_conflict_do_update(
            index_elements=[RateLimitCounter.bucket, RateLimitCounter.window_start],
            set_={"count": RateLimitCounter.count + amount},
        )
        .returning(RateLimitCounter.count)
    )
    count = await db.scalar(statement)
    if count is not None and count > limit:
        raise _refused(window, epoch, start)
