"""The export quota: bytes of a project's live `host` archives (architecture §18).

A part's chunk reserves its declared length when its URL is issued; once the part completes,
the part's size counts instead. Archives stop counting when their export is purged.
"""

import uuid
from typing import Any

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.exports.models import Destination, Export, ExportChunk, ExportPart


def used_bytes(project_id: Any) -> ColumnElement[int]:
    """An expression for the bytes ``project_id`` (a value or a correlated column) holds."""
    live = (
        Export.project_id == project_id,
        Export.destination == Destination.HOST,
        Export.purged_at.is_(None),
    )
    complete = (
        select(func.coalesce(func.sum(ExportPart.size), 0))
        .join(Export, Export.id == ExportPart.export_id)
        .where(*live, ExportPart.completed_at.is_not(None))
        .scalar_subquery()
    )
    reserved = (
        select(func.coalesce(func.sum(ExportChunk.size), 0))
        .join(Export, Export.id == ExportChunk.export_id)
        .where(*live)
        .scalar_subquery()
    )
    return complete + reserved


async def used(db: AsyncSession, project_id: uuid.UUID) -> int:
    return int(await db.scalar(select(used_bytes(project_id))) or 0)
