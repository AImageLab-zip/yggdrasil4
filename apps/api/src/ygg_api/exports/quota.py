"""Bytes of a project's live `host` export archives (architecture §18), which count against its
storage quota together with its assets (`data.assets.storage_used`).

A part's chunk reserves its declared length when its URL is issued; once the part completes,
the part's size counts instead. Archives stop counting when their export is purged.
"""

from typing import Any

from sqlalchemy import ColumnElement, func, select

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
