"""What other modules need of snapshots (WP-96)."""

from typing import Any

from sqlalchemy import exists

from ygg_api.annotations.models import Annotation
from ygg_api.data.models import Asset, Patient, Series, Study
from ygg_api.snapshots.models import SnapshotEntry


def _live(model: type[Patient | Study | Series | Asset], column: Any) -> Any:
    return exists().where(model.id == column, model.deleted_at.is_(None))


def pinned() -> Any:
    """Annotations a snapshot names whose patient and target still live: the retention purge
    keeps their tombstones, so the snapshot can still be exported after a reader deleted or
    replaced one. Deleting the data they lie in releases them (the data goes, with its
    annotations, from every snapshot)."""
    return (
        exists().where(SnapshotEntry.object_id == Annotation.id)
        & _live(Patient, Annotation.patient_id)
        & (Annotation.study_id.is_(None) | _live(Study, Annotation.study_id))
        & (Annotation.series_id.is_(None) | _live(Series, Annotation.series_id))
        & (Annotation.asset_id.is_(None) | _live(Asset, Annotation.asset_id))
    )
