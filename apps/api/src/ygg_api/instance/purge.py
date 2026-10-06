"""Purges: what is deleted from object storage, and when (spec §13, architecture §8, §9).

**After crypto-shredding** a project (`actions.delete_project`), its rows and keys are gone and
`purge_project` deletes every object under its prefix `p/{project_id}/` and aborts its multipart
uploads. It runs once right away and once more after a presigned upload URL issued before the
deletion has expired, so a PUT that was still in flight leaves nothing behind.

**The sweep** (`purge_sweep`, every 15 minutes) keeps storage in line with the rows:

- derived assets that no revision of a live annotation references (a superseded processor
  result, a labelmap save that never became a revision) are tombstoned once they are a day old
  and no unfinished job wrote them;
- pending assets whose last upload URLs were issued more than `pending_asset_ttl_seconds` ago
  (a day by default) are abandoned uploads: they are tombstoned, which frees their quota;
- the objects of tombstoned assets are deleted (their multipart uploads aborted) once any upload
  URL issued for them has expired, and the rows get `purged_at`; the rows stay as tombstones for
  clients that sync with `updatedSince`;
- multipart uploads started more than a day ago are aborted, as the bucket's lifecycle rule does
  on storage that honours it, and their assets forget them, so asking for the slot again starts
  a new upload;
- Procrastinate's finished job rows older than three days are deleted.
"""

import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from procrastinate import JobContext, RetryStrategy
from sqlalchemy import exists, func, select, update
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.engine import Row
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit, jobs
from ygg_api.annotations.models import Annotation, AnnotationRevision
from ygg_api.data.models import Asset, AssetRole, AssetState
from ygg_api.processors.models import FINAL, Job, JobOutput, OutputKind
from ygg_api.projects.models import Project
from ygg_api.settings import Settings, get_settings
from ygg_api.storage import Storage

ORPHAN_AFTER = timedelta(days=1)
"""How old an unreferenced derived asset must be before the sweep tombstones it: its upload,
completion and the revision naming it normally follow each other within seconds."""
STALE_UPLOAD_AFTER = timedelta(days=1)
"""Multipart uploads older than this are aborted (the bucket lifecycle rule's age)."""
URL_MARGIN = timedelta(minutes=1)
PURGE_BATCH = 500
JOB_RETENTION_HOURS = 72
"""Finished background jobs are kept this long (failures included) for health reports."""
OBJECT_PREFIX = "p/"
PURGE_QUEUE = "purge"

logger = logging.getLogger(__name__)


def project_prefix(project_id: uuid.UUID) -> str:
    return f"{OBJECT_PREFIX}{project_id}/"


def upload_grace(settings: Settings) -> timedelta:
    """How long after the last upload URL was issued its PUT may still arrive."""
    return timedelta(seconds=settings.s3_presign_expiry_seconds) + URL_MARGIN


def _now() -> datetime:
    return datetime.now(UTC)


# --- Deleted projects -------------------------------------------------------------------------


@dataclass(frozen=True)
class ProjectPurge:
    objects: int
    uploads: int
    """Multipart uploads aborted."""


async def purge_project(db: AsyncSession, storage: Storage, project_id: uuid.UUID) -> ProjectPurge:
    """Delete the objects and multipart uploads of a deleted project.

    Refuses (and changes nothing) while a project with this ID still exists.
    """
    if await db.get(Project, project_id) is not None:
        raise RuntimeError(f"Project {project_id} still exists; only deleted projects are purged")
    prefix = project_prefix(project_id)
    uploads = await storage.list_multipart_uploads(prefix)
    for upload in uploads:
        await storage.abort_multipart_upload(upload["Key"], upload["UploadId"])
    objects = await storage.delete_prefix(prefix)
    return ProjectPurge(objects=objects, uploads=len(uploads))


@jobs.app.task(
    name="instance.purge_project",
    queue=PURGE_QUEUE,
    retry=RetryStrategy(max_attempts=20, wait=60),
)
async def purge_project_task(project_id: str) -> None:
    target = uuid.UUID(project_id)
    async with jobs.session() as db:
        purged = await purge_project(db, Storage.from_settings(get_settings()), target)
    logger.info(
        "Deleted project purged",
        extra={"project_id": project_id, "objects": purged.objects, "uploads": purged.uploads},
    )


# --- Sweep ------------------------------------------------------------------------------------


async def tombstone_orphans(db: AsyncSession, now: datetime | None = None) -> int:
    """Tombstone derived assets older than `ORPHAN_AFTER` that no revision of a live annotation
    references and no unfinished job wrote; the caller commits. Each is audited
    `asset.delete` with no actor."""
    moment = now or _now()
    referenced = exists().where(
        AnnotationRevision.assets.contains(array([Asset.id])),
        Annotation.id == AnnotationRevision.annotation_id,
        Annotation.deleted_at.is_(None),
    )
    in_flight = exists().where(
        JobOutput.object_id == Asset.id,
        JobOutput.kind == OutputKind.ASSET,
        Job.id == JobOutput.job_id,
        Job.status.not_in(FINAL),
    )
    rows = (
        await db.execute(
            update(Asset)
            .where(
                Asset.role == AssetRole.DERIVED,
                Asset.deleted_at.is_(None),
                Asset.created_at < moment - ORPHAN_AFTER,
                ~referenced,
                ~in_flight,
            )
            .values(deleted_at=moment)
            .returning(Asset.id, Asset.project_id)
        )
    ).all()
    await _audit_deletions(db, rows)
    return len(rows)


async def tombstone_abandoned(
    db: AsyncSession, settings: Settings, now: datetime | None = None
) -> int:
    """Tombstone pending assets whose last upload URLs were issued (`updated_at`) more than
    `pending_asset_ttl_seconds` ago: every URL has expired, so nothing completes them any more,
    and the quota they hold is freed. The purge then deletes their objects and aborts their
    uploads. Each is audited `asset.delete` with no actor; the caller commits."""
    moment = now or _now()
    cutoff = moment - timedelta(seconds=settings.pending_asset_ttl_seconds)
    rows = (
        await db.execute(
            update(Asset)
            .where(
                Asset.state == AssetState.PENDING,
                Asset.deleted_at.is_(None),
                Asset.updated_at < cutoff,
            )
            .values(deleted_at=moment, updated_at=func.now())
            .returning(Asset.id, Asset.project_id)
        )
    ).all()
    await _audit_deletions(db, rows)
    return len(rows)


async def _audit_deletions(db: AsyncSession, rows: Sequence[Row[uuid.UUID, uuid.UUID]]) -> None:
    for asset_id, project_id in sorted(rows, key=lambda row: (row[1], row[0])):
        await audit.append(
            db,
            audit.AuditAction.ASSET_DELETE,
            actor_id=None,
            object_id=asset_id,
            project_id=project_id,
        )


async def purge_assets(
    db: AsyncSession, storage: Storage, grace: timedelta, now: datetime | None = None
) -> int:
    """Delete the objects of assets tombstoned more than ``grace`` ago and mark them purged,
    committing after each batch. Returns how many were purged."""
    moment = now or _now()
    purged = 0
    while True:
        batch = list(
            await db.scalars(
                select(Asset)
                .where(
                    Asset.deleted_at.is_not(None),
                    Asset.purged_at.is_(None),
                    Asset.deleted_at < moment - grace,
                )
                .order_by(Asset.deleted_at, Asset.id)
                .limit(PURGE_BATCH)
                .with_for_update(skip_locked=True)
            )
        )
        if not batch:
            return purged
        for row in batch:
            if row.upload_id is not None:
                await storage.abort_multipart_upload(row.object_key, row.upload_id)
        await storage.delete_many([row.object_key for row in batch])
        for row in batch:
            row.purged_at, row.upload_id = moment, None
        await db.commit()
        purged += len(batch)


async def abort_stale_uploads(
    db: AsyncSession, storage: Storage, now: datetime | None = None, prefix: str = OBJECT_PREFIX
) -> int:
    """Abort the multipart uploads under ``prefix`` (the projects') started before
    `STALE_UPLOAD_AFTER`, and clear them from their pending assets, committing after each: the
    creator's next slot request starts a new upload (review finding L6)."""
    cutoff = (now or _now()) - STALE_UPLOAD_AFTER
    aborted = 0
    for upload in await storage.list_multipart_uploads(prefix):
        if upload["Initiated"] < cutoff:
            await storage.abort_multipart_upload(upload["Key"], upload["UploadId"])
            await db.execute(
                update(Asset)
                .where(Asset.object_key == upload["Key"], Asset.upload_id == upload["UploadId"])
                .values(upload_id=None)
            )
            await db.commit()
            aborted += 1
    return aborted


@jobs.app.periodic(cron="*/15 * * * *")
@jobs.app.task(name="instance.purge_sweep", queueing_lock="instance.purge_sweep", pass_context=True)
async def purge_sweep(context: JobContext, timestamp: int) -> None:
    del timestamp  # the scheduled time; ages are relative to now
    settings = get_settings()
    storage = Storage.from_settings(settings)
    async with jobs.session() as db:
        orphans = await tombstone_orphans(db)
        abandoned = await tombstone_abandoned(db, settings)
        await db.commit()
        purged = await purge_assets(db, storage, upload_grace(settings))
        aborted = await abort_stale_uploads(db, storage)
    await context.app.job_manager.delete_old_jobs(
        nb_hours=JOB_RETENTION_HOURS,
        include_failed=True,
        include_cancelled=True,
        include_aborted=True,
    )
    if orphans or abandoned or purged or aborted:
        logger.info(
            "Purge sweep",
            extra={
                "orphans": orphans,
                "abandoned": abandoned,
                "purged": purged,
                "uploads_aborted": aborted,
            },
        )
