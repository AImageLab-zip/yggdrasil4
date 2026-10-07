"""Tables of exports and their inputs (spec §4 Export row, §14; architecture §18).

An export is an asynchronous job an admin's client hands to an export worker (a processor of the
kind `export-worker`): the client lists the exact objects and grants each object's key to the
worker, the worker decrypts and packages them. The server stores the grants and the sealed
parameters without being able to open them, and the plaintext the spec lists: the state, the
lease, the counters and the inputs' IDs with their kind, revision and grant epoch.
"""

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    LargeBinary,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from ygg_api.db import Base, IdMixin, TimestampMixin, enum_column, one_of


class ExportStatus(StrEnum):
    DRAFT = "draft"
    """Created; inputs may still be added. Deleted if not started within the draft TTL."""
    QUEUED = "queued"
    CLAIMED = "claimed"
    RUNNING = "running"
    UPLOADING = "uploading"
    READY = "ready"
    """Packaged; downloadable until it expires or is revoked (WP-54c)."""
    EXPIRED = "expired"
    REVOKED = "revoked"
    FAILED = "failed"
    """The worker failed it, or its lease expired three times."""
    CANCELLED = "cancelled"


LEASED = frozenset({ExportStatus.CLAIMED, ExportStatus.RUNNING, ExportStatus.UPLOADING})
"""States in which an export worker holds the export's lease."""
UNFINISHED = frozenset({ExportStatus.QUEUED} | LEASED)
"""Started and not yet ready or ended: what `YGG_EXPORT_MAX_ACTIVE` counts."""
FINAL = frozenset(
    {
        ExportStatus.READY,
        ExportStatus.EXPIRED,
        ExportStatus.REVOKED,
        ExportStatus.FAILED,
        ExportStatus.CANCELLED,
    }
)
"""States an admin can no longer cancel (a ready export is revoked instead, WP-54c)."""


class Destination(StrEnum):
    HOST = "host"
    """A plain zip in the host's export storage, behind a link (WP-54c)."""
    WORKER = "worker"
    """The worker's own storage; the host keeps status, sizes and a sealed location."""


class ExportInputKind(StrEnum):
    PATIENT = "patient"
    STUDY = "study"
    SERIES = "series"
    ASSET = "asset"
    ANNOTATION = "annotation"


class Export(IdMixin, TimestampMixin, Base):
    __tablename__ = "exports"
    __table_args__ = (
        one_of("status", ExportStatus),
        one_of("destination", Destination),
        CheckConstraint("days BETWEEN 1 AND 30", name="days"),
        CheckConstraint(
            "status NOT IN ('claimed', 'running', 'uploading') "
            "OR (lease_id IS NOT NULL AND lease_expires_at IS NOT NULL)",
            name="leased",
        ),
        # Claims: a worker's queued exports, oldest first.
        Index("ix_exports_worker_id_status_id", "worker_id", "status", "id"),
        Index("ix_exports_project_id_id", "project_id", "id"),
        # The draft sweep.
        Index("ix_exports_drafts", "created_at", postgresql_where="status = 'draft'"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    worker_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("processors.id", ondelete="CASCADE"))
    operator_visible: Mapped[bool] = mapped_column(Boolean)
    """Whether the hosting server's worker (`bundled`) decrypts it: the operator can see it."""
    destination: Mapped[Destination] = mapped_column(enum_column(Destination))
    status: Mapped[ExportStatus] = mapped_column(
        enum_column(ExportStatus), default=ExportStatus.DRAFT
    )
    days: Mapped[int]
    """How long the archive is kept once ready, 1 to 30 days."""
    parameters: Mapped[dict[str, Any]] = mapped_column(JSONB)
    """A `GrantedPayload`: an `export-parameters` small object and its key sealed to the worker;
    opaque to the server."""
    lease_id: Mapped[uuid.UUID | None]
    """The current (or last) lease; calls with another lease ID are fenced out."""
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expiries: Mapped[int] = mapped_column(default=0)
    """Leases that expired; the third fails the export."""
    objects_total: Mapped[int] = mapped_column(BigInteger, default=0)
    """Inputs, fixed at start."""
    bytes_total: Mapped[int] = mapped_column(BigInteger, default=0)
    """Ciphertext bytes of the input assets, fixed at start."""
    objects_done: Mapped[int] = mapped_column(BigInteger, default=0)
    bytes_done: Mapped[int] = mapped_column(BigInteger, default=0)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ready_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    """`ready_at` plus `days`, fixed when the export becomes ready."""
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    purged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    """The failure's sealed, signed details (`JobError`: an ID and a `job-log` small object
    bound to the project and the export)."""
    link_hash: Mapped[bytes | None] = mapped_column(LargeBinary, unique=True)
    """SHA-256 of the link token (WP-54c)."""
    link: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    """The link token as an `export-link` small object for the project's admins (WP-54c)."""
    downloads: Mapped[int] = mapped_column(default=0)


class ExportInput(Base):
    """An object an export packages, with its key granted to the export worker."""

    __tablename__ = "export_inputs"
    __table_args__ = (
        one_of("kind", ExportInputKind),
        CheckConstraint("(kind = 'annotation') = (revision IS NOT NULL)", name="revision"),
    )

    export_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("exports.id", ondelete="CASCADE"), primary_key=True
    )
    object_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    kind: Mapped[ExportInputKind] = mapped_column(enum_column(ExportInputKind))
    revision: Mapped[int | None]
    """The annotation revision the export reads (annotations only)."""
    epoch: Mapped[int]
    """The epoch of the object's key, which the grant binds."""
    grant: Mapped[bytes] = mapped_column(LargeBinary)
    """The object key HPKE-sealed to the worker (`bound-object-key-grant`)."""
