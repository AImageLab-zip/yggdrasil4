"""Retention (WP-37): how long deleted rows and handled project requests are kept.

Both periods are instance settings and unset by default, which keeps everything (the behaviour
before WP-37). The daily sweep (`retention_sweep`) applies them:

- **Tombstones** (`tombstone_retention_days`): deleting a patient, study, series, asset or
  annotation only tombstones its row, so clients syncing with `updatedSince` learn of it
  (architecture §5). Once the deletion is older than the period, the row goes for good, with its
  encrypted metadata, children first (annotations with their revisions, then purged assets,
  series, studies, patients) and only when nothing still refers to it. Lists then refuse an
  `updatedSince` older than the sync horizon (`data.rows.sync_horizon`, one day inside the
  period) with 410 `sync-expired`, and clients list everything again. Audit events keep the
  deleted objects' IDs; job inputs and outputs keep theirs too.
- **Project requests** (`project_request_retention_days`): approved and declined requests hold
  the requester's name, institution and email (spec §4), which the decision no longer needs.
  They are deleted once decided longer ago than the period, each recorded in the instance
  chain (`project-request.purge`, no actor).
"""

import logging
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Any, cast

from sqlalchemy import CursorResult, delete, exists
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit, jobs
from ygg_api.annotations.models import Annotation, AnnotationRevision
from ygg_api.data.models import Asset, Patient, Series, Study
from ygg_api.instance.models import ProjectRequest, RequestStatus
from ygg_api.settings import Settings, get_settings
from ygg_api.snapshots.service import pinned

FINAL = (RequestStatus.APPROVED, RequestStatus.DECLINED)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Purged:
    annotations: int = 0
    assets: int = 0
    series: int = 0
    studies: int = 0
    patients: int = 0
    requests: int = 0


def _count(result: Any) -> int:
    return int(cast("CursorResult[Any]", result).rowcount)


async def purge_tombstones(db: AsyncSession, cutoff: datetime) -> Purged:
    """Delete rows tombstoned before ``cutoff`` that nothing refers to any more; the caller
    commits. Revisions go with their annotations (foreign key cascade); an asset goes only once
    its object is purged (`assets.purged_at`) and no remaining revision names it (WP-40)."""
    annotations = _count(
        await db.execute(
            delete(Annotation).where(
                Annotation.deleted_at.is_not(None),
                Annotation.deleted_at < cutoff,
                # Archived annotations (WP-95) are kept, readable and exportable.
                Annotation.archived_at.is_(None),
                # So are those a snapshot names while their data lives (WP-96).
                ~pinned(),
            )
        )
    )
    assets = _count(
        await db.execute(
            delete(Asset).where(
                Asset.deleted_at.is_not(None),
                Asset.deleted_at < cutoff,
                Asset.purged_at.is_not(None),
                ~exists().where(Annotation.asset_id == Asset.id),
                ~exists().where(AnnotationRevision.assets.contains(array([Asset.id]))),
            )
        )
    )
    series = _count(
        await db.execute(
            delete(Series).where(
                Series.deleted_at.is_not(None),
                Series.deleted_at < cutoff,
                ~exists().where(Asset.series_id == Series.id),
                ~exists().where(Annotation.series_id == Series.id),
            )
        )
    )
    studies = _count(
        await db.execute(
            delete(Study).where(
                Study.deleted_at.is_not(None),
                Study.deleted_at < cutoff,
                ~exists().where(Series.study_id == Study.id),
                ~exists().where(Asset.study_id == Study.id),
                ~exists().where(Annotation.study_id == Study.id),
            )
        )
    )
    patients = _count(
        await db.execute(
            delete(Patient).where(
                Patient.deleted_at.is_not(None),
                Patient.deleted_at < cutoff,
                ~exists().where(Study.patient_id == Patient.id),
                ~exists().where(Asset.patient_id == Patient.id),
                ~exists().where(Annotation.patient_id == Patient.id),
            )
        )
    )
    return Purged(annotations, assets, series, studies, patients)


async def purge_requests(db: AsyncSession, cutoff: datetime) -> int:
    """Delete approved and declined requests decided before ``cutoff``, each audited in the
    instance chain; the caller commits."""
    ids = list(
        await db.scalars(
            delete(ProjectRequest)
            .where(
                ProjectRequest.status.in_(FINAL),
                ProjectRequest.handled_at.is_not(None),
                ProjectRequest.handled_at < cutoff,
            )
            .returning(ProjectRequest.id)
        )
    )
    for request_id in sorted(ids):
        await audit.append(
            db,
            audit.AuditAction.PROJECT_REQUEST_PURGE,
            actor_id=None,
            object_id=request_id,
            instance=True,
        )
    return len(ids)


async def apply_retention(
    db: AsyncSession, settings: Settings, now: datetime | None = None
) -> Purged:
    """Apply both periods (those that are set) and commit."""
    moment = now or datetime.now(UTC)
    purged = Purged()
    if settings.tombstone_retention_days is not None:
        cutoff = moment - timedelta(days=settings.tombstone_retention_days)
        purged = await purge_tombstones(db, cutoff)
    if settings.project_request_retention_days is not None:
        cutoff = moment - timedelta(days=settings.project_request_retention_days)
        purged = replace(purged, requests=await purge_requests(db, cutoff))
    await db.commit()
    return purged


@jobs.app.periodic(cron="41 3 * * *")
@jobs.app.task(name="instance.retention_sweep", queueing_lock="instance.retention_sweep")
async def retention_sweep(timestamp: int) -> None:
    del timestamp  # the scheduled time; ages are relative to now
    async with jobs.session() as db:
        purged = await apply_retention(db, get_settings())
    if any(asdict(purged).values()):
        logger.info("Retention sweep", extra={"deleted": asdict(purged)})
