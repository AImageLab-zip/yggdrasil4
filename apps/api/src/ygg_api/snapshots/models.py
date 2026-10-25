"""Tables of dataset snapshots (spec §4 Snapshot row, §14; architecture §33).

A snapshot is a frozen dataset release: the exact objects of a project and the revision of each
annotation it holds, which an admin's client chose, listed and signed (YGG1 1.6 §6.4). The server
keeps the list as plaintext (object IDs, kinds, revisions and the annotations' statuses when the
snapshot was made), the admin's signed statement, and the snapshot's name and notes sealed as a
`project-text` small object it cannot open. An export of a snapshot reads its annotations at
these revisions, however they changed since.
"""

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, LargeBinary
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from ygg_api.annotations.models import RevisionStatus
from ygg_api.db import Base, IdMixin, TimestampMixin, enum_column, one_of


class SnapshotEntryKind(StrEnum):
    """What a snapshot holds: the kinds of objects an export packages, the process log aside."""

    PATIENT = "patient"
    STUDY = "study"
    SERIES = "series"
    ASSET = "asset"
    ANNOTATION = "annotation"


class Snapshot(IdMixin, TimestampMixin, Base):
    """A snapshot: a draft while its client lists its entries, then sealed by its statement."""

    __tablename__ = "snapshots"
    __table_args__ = (
        CheckConstraint("manifest_version >= 1", name="manifest_version"),
        CheckConstraint(
            "(sealed_at IS NULL) = (statement IS NULL)"
            " AND (sealed_at IS NULL) = (statement_signature IS NULL)",
            name="sealed",
        ),
        Index("ix_snapshots_project_id_id", "project_id", "id"),
        # The draft sweep.
        Index("ix_snapshots_drafts", "created_at", postgresql_where="sealed_at IS NULL"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    manifest_version: Mapped[int]
    """The manifest version the snapshot was made under (the project's when it was sealed)."""
    consensus: Mapped[bool] = mapped_column(Boolean)
    """Whether a recorded consensus replaced the readers' annotations it combines."""
    notes: Mapped[dict[str, Any]] = mapped_column(JSONB)
    """The name and notes, an `EncryptedText` (`project-text`, its `id` the snapshot's)."""
    sealed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """When its statement was accepted; null for a draft, which the sweep deletes in a day."""
    statement: Mapped[bytes | None] = mapped_column(LargeBinary)
    """The snapshot statement the admin signed (YGG1 1.6 §6.4; plaintext, spec §4)."""
    statement_signature: Mapped[bytes | None] = mapped_column(LargeBinary)
    entries: Mapped[int] = mapped_column(default=0)
    """How many objects it holds."""
    counts: Mapped[dict[str, int]] = mapped_column(JSONB, default=dict)
    """Entries per kind."""


class SnapshotEntry(Base):
    """An object a snapshot holds, at a revision for annotations."""

    __tablename__ = "snapshot_entries"
    __table_args__ = (
        one_of("kind", SnapshotEntryKind),
        one_of("status", RevisionStatus),
        CheckConstraint(
            "(kind = 'annotation') = (revision IS NOT NULL)"
            " AND (kind = 'annotation') = (status IS NOT NULL)",
            name="revision",
        ),
        # The retention purge keeps annotations a snapshot holds (`snapshots.service.pinned`).
        Index("ix_snapshot_entries_object_id", "object_id"),
    )

    snapshot_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("snapshots.id", ondelete="CASCADE"), primary_key=True
    )
    object_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    kind: Mapped[SnapshotEntryKind] = mapped_column(enum_column(SnapshotEntryKind))
    revision: Mapped[int | None]
    """The annotation's revision (annotations only)."""
    status: Mapped[RevisionStatus | None] = mapped_column(enum_column(RevisionStatus))
    """The annotation's status when the snapshot was made (annotations only): the server's word,
    like every status (submitting changes it without a revision). `accepted` and `rejected` only
    in snapshots made while annotations were reviewed."""
