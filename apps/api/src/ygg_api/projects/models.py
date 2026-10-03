"""Tables of projects, sites, memberships, the signed log and manifest versions.

Plaintext columns are the ones spec §4 lists. Protocol text, internal notes and site contact
details are `EncryptedText` (specs/common) under the project's keys.
"""

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from ygg_api.db import Base, IdMixin, TimestampMixin, enum_column, one_of


class ProjectStatus(StrEnum):
    SHELL = "shell"
    """Created; no project keys yet."""
    KEYED = "keyed"
    """Epoch 1 exists; fewer than two admins hold its key."""
    ACTIVE = "active"
    READ_ONLY = "read-only"
    ARCHIVED = "archived"
    SUSPENDED = "suspended"


class MembershipState(StrEnum):
    INVITED = "invited"
    AWAITING_KEY = "awaiting_key"
    ACTIVE = "active"
    REMOVED = "removed"


class Project(IdMixin, TimestampMixin, Base):
    __tablename__ = "projects"
    __table_args__ = (
        one_of("status", ProjectStatus),
        CheckConstraint(
            "resume_status IS NULL OR resume_status IN "
            "('shell', 'keyed', 'active', 'read-only', 'archived')",
            name="resume_status",
        ),
        CheckConstraint(
            "(status = 'suspended') = (resume_status IS NOT NULL)", name="suspension_resumes"
        ),
    )

    slug: Mapped[str] = mapped_column(String(63), unique=True)
    title: Mapped[str] = mapped_column(String(200))
    summary: Mapped[str] = mapped_column(Text, default="")
    """Public summary, plaintext."""
    status: Mapped[ProjectStatus] = mapped_column(
        enum_column(ProjectStatus), default=ProjectStatus.SHELL
    )
    resume_status: Mapped[ProjectStatus | None] = mapped_column(enum_column(ProjectStatus))
    """While suspended, the status that lifting the suspension restores."""
    quota_storage_bytes: Mapped[int] = mapped_column(BigInteger)
    quota_members: Mapped[int]
    quota_processors: Mapped[int]
    manifest_version: Mapped[int | None]
    """The latest published manifest version; null before the first."""
    epoch: Mapped[int] = mapped_column(default=0)
    """The current key epoch; 0 until the project is keyed (WP-10)."""
    creator_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    """The first admin, who signs the genesis record."""
    protocol: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    """Full protocol text: `EncryptedText`."""
    notes: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    """Internal notes: `EncryptedText`."""


class Site(IdMixin, TimestampMixin, Base):
    """A contributing centre of a project."""

    __tablename__ = "sites"
    __table_args__ = (
        UniqueConstraint("project_id", "name"),
        # Target of the (project_id, site_id) foreign keys that keep site scopes in-project.
        UniqueConstraint("project_id", "id", name="uq_sites_project_id_id"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(200))
    """Display name, plaintext."""
    contact: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    """Contact details: `EncryptedText`."""


class Membership(TimestampMixin, Base):
    """A user's role in a project, with per-member flags and an optional site scope.

    `role` is a permission-bundle name (`ygg_api.projects.authz`), not constrained here, so new
    roles need no schema change.
    """

    __tablename__ = "memberships"
    __table_args__ = (
        one_of("state", MembershipState),
        ForeignKeyConstraint(
            ["project_id", "site_id"],
            ["sites.project_id", "sites.id"],
            name="fk_memberships_site",
        ),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True, index=True)
    role: Mapped[str] = mapped_column(String(32))
    state: Mapped[MembershipState] = mapped_column(enum_column(MembershipState))
    can_upload: Mapped[bool] = mapped_column(default=False)
    reviewer: Mapped[bool] = mapped_column(default=False)
    can_run_processors: Mapped[bool] = mapped_column(default=False)
    can_export: Mapped[bool] = mapped_column(default=False)
    site_id: Mapped[uuid.UUID | None]
    """Limits the member to one site; admins see every site whatever this says."""


class LogRecord(Base):
    """One record of a project's signed log (specs/ygg1 §13 and §14), stored exactly as received."""

    __tablename__ = "signed_log"

    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    seq: Mapped[int] = mapped_column(primary_key=True)
    type: Mapped[str] = mapped_column(String(32))
    record: Mapped[bytes] = mapped_column(LargeBinary)
    signature: Mapped[bytes] = mapped_column(LargeBinary)
    signer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ManifestVersion(Base):
    """A published manifest: the exact UTF-8 bytes its `manifest` log record hashes."""

    __tablename__ = "manifest_versions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["project_id", "log_seq"],
            ["signed_log.project_id", "signed_log.seq"],
            name="fk_manifest_versions_log_record",
        ),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    version: Mapped[int] = mapped_column(primary_key=True)
    document: Mapped[bytes] = mapped_column(LargeBinary)
    sha256: Mapped[bytes] = mapped_column(LargeBinary)
    log_seq: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
