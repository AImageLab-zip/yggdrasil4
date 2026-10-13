"""Dataset snapshots (WP-96)

A snapshot is a frozen dataset release: the objects of a project and each annotation's revision
an admin's client listed and signed (YGG1 1.6 §6.4), with the annotations' statuses at the time,
its name and notes sealed, and its statement. An export may package a snapshot (`snapshot_id`):
its annotations are then read at the snapshot's revisions.

Revision ID: 0036
Revises: 0035
Create Date: 2026-10-13 21:36:30.971272
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0036"
down_revision: str | None = "0035"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "snapshots",
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("manifest_version", sa.Integer(), nullable=False),
        sa.Column("consensus", sa.Boolean(), nullable=False),
        sa.Column("notes", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("sealed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("statement", sa.LargeBinary(), nullable=True),
        sa.Column("statement_signature", sa.LargeBinary(), nullable=True),
        sa.Column("entries", sa.Integer(), nullable=False),
        sa.Column("counts", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "(sealed_at IS NULL) = (statement IS NULL)"
            " AND (sealed_at IS NULL) = (statement_signature IS NULL)",
            name=op.f("ck_snapshots_sealed"),
        ),
        sa.CheckConstraint("manifest_version >= 1", name=op.f("ck_snapshots_manifest_version")),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_snapshots_created_by_users")
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_snapshots_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_snapshots")),
    )
    op.create_index(
        "ix_snapshots_drafts",
        "snapshots",
        ["created_at"],
        unique=False,
        postgresql_where="sealed_at IS NULL",
    )
    op.create_index("ix_snapshots_project_id_id", "snapshots", ["project_id", "id"], unique=False)
    op.create_table(
        "snapshot_entries",
        sa.Column("snapshot_id", sa.Uuid(), nullable=False),
        sa.Column("object_id", sa.Uuid(), nullable=False),
        sa.Column(
            "kind",
            sa.Enum(
                "patient",
                "study",
                "series",
                "asset",
                "annotation",
                name="exportinputkind",
                native_enum=False,
            ),
            nullable=False,
        ),
        sa.Column("revision", sa.Integer(), nullable=True),
        sa.Column(
            "status",
            sa.Enum(
                "draft",
                "submitted",
                "accepted",
                "rejected",
                "proposal",
                name="annotationstatus",
                native_enum=False,
            ),
            nullable=True,
        ),
        sa.CheckConstraint(
            "(kind = 'annotation') = (revision IS NOT NULL)"
            " AND (kind = 'annotation') = (status IS NOT NULL)",
            name=op.f("ck_snapshot_entries_revision"),
        ),
        sa.CheckConstraint(
            "kind IN ('patient', 'study', 'series', 'asset', 'annotation')",
            name=op.f("ck_snapshot_entries_kind"),
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'submitted', 'accepted', 'rejected', 'proposal')",
            name=op.f("ck_snapshot_entries_status"),
        ),
        sa.ForeignKeyConstraint(
            ["snapshot_id"],
            ["snapshots.id"],
            name=op.f("fk_snapshot_entries_snapshot_id_snapshots"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("snapshot_id", "object_id", name=op.f("pk_snapshot_entries")),
    )
    op.create_index(
        "ix_snapshot_entries_object_id", "snapshot_entries", ["object_id"], unique=False
    )
    op.add_column("exports", sa.Column("snapshot_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_exports_snapshot_id_snapshots"),
        "exports",
        "snapshots",
        ["snapshot_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("fk_exports_snapshot_id_snapshots"), "exports", type_="foreignkey")
    op.drop_column("exports", "snapshot_id")
    op.drop_index("ix_snapshot_entries_object_id", table_name="snapshot_entries")
    op.drop_table("snapshot_entries")
    op.drop_index("ix_snapshots_project_id_id", table_name="snapshots")
    op.drop_index(
        "ix_snapshots_drafts", table_name="snapshots", postgresql_where="sealed_at IS NULL"
    )
    op.drop_table("snapshots")
