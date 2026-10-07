"""Lease expiry: a periodic task puts jobs whose lease expired back in the queue.

Export leases expire in the same task (``exports.expiry.expire_leases``).

A processor that stops sending heartbeats loses its lease once ``lease_expires_at`` passes (its
calls answer `lease-lost` from then on); this task then requeues the job for the next claim. The
third expired lease makes the job `expired` instead (spec §10).
"""

import logging
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit, jobs
from ygg_api.exports import expiry as exports_expiry
from ygg_api.processors.models import LEASED, Job, JobStatus

MAX_EXPIRIES = 3

logger = logging.getLogger(__name__)


async def expire_leases(db: AsyncSession, now: datetime | None = None) -> tuple[int, int]:
    """Requeue or expire every job whose lease expired before ``now``; the caller commits.

    Returns how many jobs were requeued and how many expired.
    """
    moment = now or datetime.now(UTC)
    stale = await db.scalars(
        select(Job)
        .where(Job.status.in_(LEASED), Job.lease_expires_at < moment)
        .order_by(Job.id)
        .with_for_update(skip_locked=True)
    )
    requeued = expired = 0
    for job in stale:
        job.expiries += 1
        if job.expiries >= MAX_EXPIRIES:
            job.status, action = JobStatus.EXPIRED, audit.AuditAction.JOB_EXPIRE
            expired += 1
        else:
            job.status, action = JobStatus.QUEUED, audit.AuditAction.JOB_REQUEUE
            requeued += 1
        await audit.append(
            db,
            action,
            actor_id=None,
            object_id=job.id,
            project_id=job.project_id,
            site_id=job.site_id,
        )
    return requeued, expired


@jobs.app.periodic(cron="* * * * *")
@jobs.app.task(name="processors.expire_leases", queueing_lock="processors.expire_leases")
async def expire_leases_task(timestamp: int) -> None:
    del timestamp  # the scheduled time; expiry is relative to now
    async with jobs.session() as db:
        requeued, expired = await expire_leases(db)
        exports_requeued, exports_failed = await exports_expiry.expire_leases(db)
        await db.commit()
    if requeued or expired:
        logger.info("Leases expired", extra={"requeued": requeued, "expired": expired})
    if exports_requeued or exports_failed:
        logger.info(
            "Export leases expired",
            extra={"requeued": exports_requeued, "failed": exports_failed},
        )
