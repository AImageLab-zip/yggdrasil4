"""Deleting export archives: the purge of one export and the export sweep (architecture §18).

Export archives are plaintext, so they must not outlive their export. Their objects live in the
export bucket under ``x/{export id}/``, which nothing else writes:

- **Purge of one export** (`purge_export`, a job deferred in the same transaction as the change
  that ends the export: revocation, cancellation, failure): aborts the export's multipart uploads,
  deletes its objects and, once storage holds nothing under its prefix, sets `purged_at` (audited
  `export.purge`, no actor). Repeating it is harmless.
- **The sweep** (`exports.sweep`, every 15 minutes): ready exports past `expires_at` become
  `expired` (`export.expire`); started exports not ready within `export_build_timeout_hours` fail
  (`export.fail`); every ended `host` export not yet purged is purged; and the bucket is
  reconciled: every object or multipart upload that does not belong to a live (not yet purged)
  export is deleted, whatever its key, since the bucket is the exports' alone.

A `worker`-destination export keeps nothing on the host: its worker deletes its copy and confirms
it (`…:purged`), which sets `purged_at`.
"""

import logging
import re
import uuid
from datetime import UTC, datetime, timedelta

from procrastinate import RetryStrategy
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit, jobs
from ygg_api.exports.models import (
    ENDED,
    UNFINISHED,
    Destination,
    Export,
    ExportChunk,
    ExportPart,
    ExportStatus,
)
from ygg_api.settings import Settings, get_settings
from ygg_api.storage import Storage

PREFIX = "x/"
EXPORT_KEY = re.compile(r"^x/([0-9a-f-]{36})/")
PURGE_QUEUE = "purge"

logger = logging.getLogger(__name__)


def export_prefix(export_id: uuid.UUID) -> str:
    return f"{PREFIX}{export_id}/"


def _now() -> datetime:
    return datetime.now(UTC)


async def schedule_purge(db: AsyncSession, export: Export) -> None:
    """Delete the export's stored archive once the caller's transaction commits (`host` only;
    the sweep catches it if the job is lost)."""
    if export.destination is Destination.HOST:
        await jobs.defer(db, purge_export_task, export_id=str(export.id))


async def _empty(storage: Storage, prefix: str) -> bool:
    return not await storage.list_keys(prefix) and not await storage.list_multipart_uploads(prefix)


async def purge_export(db: AsyncSession, storage: Storage, export_id: uuid.UUID) -> bool:
    """Delete an ended `host` export's objects and uploads and mark it purged. Returns whether
    it is purged now. Exports that have not ended, or that are gone, keep their objects (the
    reconciliation removes those of deleted rows)."""
    export = await db.scalar(select(Export).where(Export.id == export_id).with_for_update())
    if export is None or export.status not in ENDED or export.destination is not Destination.HOST:
        await db.rollback()
        return False
    if export.purged_at is not None:
        await db.rollback()
        return True
    prefix = export_prefix(export_id)
    for upload in await storage.list_multipart_uploads(prefix):
        await storage.abort_multipart_upload(upload["Key"], upload["UploadId"])
    await storage.delete_prefix(prefix)
    if not await _empty(storage, prefix):
        await db.rollback()
        return False
    await db.execute(delete(ExportChunk).where(ExportChunk.export_id == export_id))
    await db.execute(
        delete(ExportPart).where(
            ExportPart.export_id == export_id, ExportPart.completed_at.is_(None)
        )
    )
    export.purged_at = _now()
    await audit.append(
        db,
        audit.AuditAction.EXPORT_PURGE,
        actor_id=None,
        object_id=export.id,
        project_id=export.project_id,
    )
    await db.commit()
    return True


@jobs.app.task(
    name="exports.purge_export",
    queue=PURGE_QUEUE,
    retry=RetryStrategy(max_attempts=10, wait=60),
)
async def purge_export_task(export_id: str) -> None:
    async with jobs.session() as db:
        purged = await purge_export(db, Storage.for_exports(get_settings()), uuid.UUID(export_id))
    logger.info("Export purge", extra={"export_id": export_id, "purged": purged})


async def expire_ready(db: AsyncSession, now: datetime | None = None) -> int:
    """Ready exports past their expiry become `expired` (the link already answers 410); the
    caller commits and purges them."""
    moment = now or _now()
    rows = list(
        await db.scalars(
            select(Export)
            .where(Export.status == ExportStatus.READY, Export.expires_at <= moment)
            .order_by(Export.id)
            .with_for_update(skip_locked=True)
        )
    )
    for export in rows:
        export.status = ExportStatus.EXPIRED
        await audit.append(
            db,
            audit.AuditAction.EXPORT_EXPIRE,
            actor_id=None,
            object_id=export.id,
            project_id=export.project_id,
        )
    return len(rows)


async def fail_overdue(db: AsyncSession, settings: Settings, now: datetime | None = None) -> int:
    """Started exports that are not ready within the build timeout fail; the caller commits."""
    cutoff = (now or _now()) - timedelta(hours=settings.export_build_timeout_hours)
    rows = list(
        await db.scalars(
            select(Export)
            .where(Export.status.in_(UNFINISHED), Export.started_at < cutoff)
            .order_by(Export.id)
            .with_for_update(skip_locked=True)
        )
    )
    for export in rows:
        export.status = ExportStatus.FAILED
        await audit.append(
            db,
            audit.AuditAction.EXPORT_FAIL,
            actor_id=None,
            object_id=export.id,
            project_id=export.project_id,
        )
    return len(rows)


async def reconcile(db: AsyncSession, storage: Storage) -> int:
    """Delete every object and abort every multipart upload in the export bucket that belongs
    to no live export (no row, or a row already purged), whatever its key. Returns how many
    objects and uploads went."""
    keys = await storage.list_keys()
    uploads = await storage.list_multipart_uploads("")
    owners: set[uuid.UUID] = set()
    for key in [*keys, *(upload["Key"] for upload in uploads)]:
        if (match := EXPORT_KEY.match(key)) is not None:
            try:
                owners.add(uuid.UUID(match.group(1)))
            except ValueError:
                continue
    live = (
        set(
            await db.scalars(
                select(Export.id).where(Export.id.in_(owners), Export.purged_at.is_(None))
            )
        )
        if owners
        else set()
    )
    await db.rollback()

    def owned(key: str) -> bool:
        match = EXPORT_KEY.match(key)
        if match is None:
            return False
        try:
            return uuid.UUID(match.group(1)) in live
        except ValueError:
            return False

    removed = 0
    for upload in uploads:
        if not owned(upload["Key"]):
            await storage.abort_multipart_upload(upload["Key"], upload["UploadId"])
            removed += 1
    stray = [key for key in keys if not owned(key)]
    await storage.delete_many(stray)
    return removed + len(stray)


async def sweep(
    db: AsyncSession, storage: Storage, settings: Settings, now: datetime | None = None
) -> dict[str, int]:
    """Expire, fail, purge and reconcile (see the module's docstring)."""
    expired = await expire_ready(db, now)
    failed = await fail_overdue(db, settings, now)
    await db.commit()
    ended = list(
        await db.scalars(
            select(Export.id)
            .where(
                Export.status.in_(ENDED),
                Export.destination == Destination.HOST,
                Export.purged_at.is_(None),
            )
            .order_by(Export.id)
        )
    )
    await db.rollback()
    purged = 0
    for export_id in ended:
        purged += await purge_export(db, storage, export_id)
    removed = await reconcile(db, storage)
    return {"expired": expired, "failed": failed, "purged": purged, "reconciled": removed}


@jobs.app.periodic(cron="*/15 * * * *")
@jobs.app.task(name="exports.sweep", queue=PURGE_QUEUE, queueing_lock="exports.sweep")
async def sweep_task(timestamp: int) -> None:
    del timestamp  # the scheduled time; ages are relative to now
    settings = get_settings()
    async with jobs.session() as db:
        counts = await sweep(db, Storage.for_exports(settings), settings)
    if any(counts.values()):
        logger.info("Export sweep", extra=counts)
