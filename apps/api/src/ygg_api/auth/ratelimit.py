"""Fixed-window request counters in PostgreSQL.

Subjects (emails, client networks) are stored as an HMAC under the server pepper, so the table
does not list who tried to sign in.
"""

import hashlib
import hmac
from datetime import UTC, datetime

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


async def hit(
    db: AsyncSession,
    settings: Settings,
    kind: str,
    subject: str,
    limit: int,
    *,
    window_seconds: int | None = None,
) -> None:
    """Count one request by ``subject``; answer 429 once it exceeds ``limit`` this window
    (``rate_limit_window_seconds`` unless ``window_seconds`` is given).

    The count is written in the caller's transaction, so the caller must commit it.
    """
    window = window_seconds or settings.rate_limit_window_seconds
    epoch = int(datetime.now(UTC).timestamp())
    start = epoch - epoch % window
    bucket = subject_hash(settings, kind, subject)
    statement = (
        insert(RateLimitCounter)
        .values(bucket=bucket, window_start=datetime.fromtimestamp(start, UTC), count=1)
        .on_conflict_do_update(
            index_elements=[RateLimitCounter.bucket, RateLimitCounter.window_start],
            set_={"count": RateLimitCounter.count + 1},
        )
        .returning(RateLimitCounter.count)
    )
    count = await db.scalar(statement)
    if count is not None and count > limit:
        raise ProblemError(
            429,
            "rate-limited",
            "Too many attempts; try again later.",
            headers={"Retry-After": str(start + window - epoch)},
        )
