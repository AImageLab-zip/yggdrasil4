"""Who is using the instance, for a superadmin choosing a time for maintenance (architecture §42).

`GET /v1/admin/activity` answers who is online (a session seen recently), the work in progress a
restart would interrupt, and how many accounts were active in each hour of the last eight weeks
(`activity_hours`, written when a session opens or refreshes), which the console draws as a
weekday-by-hour chart in the viewer's time zone. Plaintext metadata only (spec §4): accounts,
counts and times, nothing about projects.
"""

import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter
from sqlalchemy import distinct, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.annotations.models import AnnotationSession
from ygg_api.auth.housekeeping import ACTIVITY_RETENTION
from ygg_api.auth.models import AccountTier, ActivityHour, User
from ygg_api.auth.models import Session as SessionRow
from ygg_api.auth.sessions import Superadmin
from ygg_api.data.models import Asset, AssetState
from ygg_api.db import Session
from ygg_api.exports.models import LEASED as EXPORT_LEASED
from ygg_api.exports.models import Export
from ygg_api.processors.models import LEASED as JOB_LEASED
from ygg_api.processors.models import Job
from ygg_api.schema import ApiModel

router = APIRouter(prefix="/admin/activity", tags=["admin"])

ONLINE = timedelta(minutes=15)
"""A session refreshed this recently counts as online (access tokens last 10 minutes, so an
open tab refreshes at least that often)."""
UPLOADING = timedelta(minutes=30)
"""A pending asset whose slot was issued this recently counts as an upload in progress."""
MAX_ONLINE = 200


class OnlineUser(ApiModel):
    user_id: uuid.UUID
    email: str
    display_name: str | None
    """Given and family name from the profile, when the account gave them."""
    last_seen_at: datetime
    """The latest refresh of any of its sessions."""
    demo: bool
    """A demo account (signed up on its own)."""


class InProgress(ApiModel):
    """Work a restart would interrupt (clients retry, but people notice)."""

    uploads: int
    """Assets whose upload slot was issued in the last 30 minutes and not completed."""
    uploaders: int
    """The accounts uploading them."""
    exports: int
    """Exports a worker is packaging (claimed, running or uploading)."""
    processor_jobs: int
    """Processor jobs a processor holds (claimed, running or uploading)."""
    annotation_sessions: int
    """Open annotation sessions seen in the last 15 minutes."""
    background_jobs: int
    """Background tasks running now (emails, purges, sweeps)."""


class ActiveHour(ApiModel):
    hour: datetime
    """The start of the hour (UTC)."""
    users: int
    """Accounts that opened or refreshed a session in it."""


class Activity(ApiModel):
    online: list[OnlineUser]
    """Accounts with an open session seen in the last 15 minutes, latest first (at most 200)."""
    in_progress: InProgress
    hours: list[ActiveHour]
    """Active accounts per hour over the last 56 days, oldest first; hours without any are
    left out."""


def _display_name(user: User) -> str | None:
    names = [n for n in (user.given_name, user.family_name) if n]
    return " ".join(names) or None


async def _online(db: AsyncSession, now: datetime) -> list[OnlineUser]:
    seen = func.max(SessionRow.last_seen_at).label("seen")
    recent = (
        select(SessionRow.user_id, seen)
        .where(
            SessionRow.revoked_at.is_(None),
            SessionRow.expires_at > now,
            SessionRow.last_seen_at >= now - ONLINE,
        )
        .group_by(SessionRow.user_id)
        .subquery()
    )
    rows = await db.execute(
        select(User, recent.c.seen)
        .join(recent, recent.c.user_id == User.id)
        .order_by(recent.c.seen.desc(), User.id)
        .limit(MAX_ONLINE)
    )
    return [
        OnlineUser(
            user_id=user.id,
            email=user.email,
            display_name=_display_name(user),
            last_seen_at=last_seen,
            demo=user.tier is AccountTier.DEMO,
        )
        for user, last_seen in rows
    ]


async def _in_progress(db: AsyncSession, now: datetime) -> InProgress:
    uploads = (
        await db.execute(
            select(func.count(), func.count(distinct(Asset.creator_user_id))).where(
                Asset.state == AssetState.PENDING,
                Asset.deleted_at.is_(None),
                Asset.updated_at >= now - UPLOADING,
            )
        )
    ).one()
    exports = await db.scalar(
        select(func.count()).select_from(Export).where(Export.status.in_(EXPORT_LEASED))
    )
    jobs = await db.scalar(select(func.count()).select_from(Job).where(Job.status.in_(JOB_LEASED)))
    sessions = await db.scalar(
        select(func.count())
        .select_from(AnnotationSession)
        .where(AnnotationSession.ended_at.is_(None), AnnotationSession.last_seen_at >= now - ONLINE)
    )
    background = await db.scalar(
        text("SELECT count(*) FROM procrastinate_jobs WHERE status = 'doing'")
    )
    return InProgress(
        uploads=uploads[0],
        uploaders=uploads[1],
        exports=exports or 0,
        processor_jobs=jobs or 0,
        annotation_sessions=sessions or 0,
        background_jobs=background or 0,
    )


async def _hours(db: AsyncSession, now: datetime) -> list[ActiveHour]:
    rows = await db.execute(
        select(ActivityHour.hour, func.count())
        .where(ActivityHour.hour >= now - ACTIVITY_RETENTION)
        .group_by(ActivityHour.hour)
        .order_by(ActivityHour.hour)
    )
    return [ActiveHour(hour=hour, users=users) for hour, users in rows]


@router.get("")
async def get_activity(auth: Superadmin, db: Session) -> Activity:
    """Who is online, what is in progress, and active accounts per hour over eight weeks: for
    choosing a quiet time for maintenance."""
    del auth
    now = datetime.now(UTC)
    return Activity(
        online=await _online(db, now),
        in_progress=await _in_progress(db, now),
        hours=await _hours(db, now),
    )
