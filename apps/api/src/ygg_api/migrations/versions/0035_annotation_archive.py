"""Archived annotations and migrated revisions (WP-95)

A manifest edit may remove or redefine what annotations use, archiving them or migrating them in
the same publication. An archived annotation is a tombstone that stays (`archived_at`, with the
manifest version that archived it): live queries and the reader indexes leave it out, the purge
keeps it, and it stays readable and exportable. A migrated revision names the admin whose client
wrote it (`migrated_by`); its actor stays the annotation's author.

Revision ID: 0035
Revises: 0034
Create Date: 2026-10-13 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0035"
down_revision: str | None = "0034"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("annotations", sa.Column("archived_at", sa.DateTime(timezone=True)))
    op.add_column("annotations", sa.Column("archived_version", sa.Integer()))
    op.create_check_constraint(
        op.f("ck_annotations_archive"),
        "annotations",
        "(archived_at IS NULL) = (archived_version IS NULL)"
        " AND (archived_at IS NULL OR deleted_at IS NOT NULL)",
    )
    op.create_index(
        "ix_annotations_archived",
        "annotations",
        ["project_id", "archived_at", "id"],
        postgresql_where=sa.text("archived_at IS NOT NULL"),
    )
    op.add_column(
        "annotation_revisions",
        sa.Column(
            "migrated_by",
            sa.Uuid(),
            sa.ForeignKey("users.id", name=op.f("fk_annotation_revisions_migrated_by_users")),
        ),
    )


def downgrade() -> None:
    op.drop_column("annotation_revisions", "migrated_by")
    op.drop_index("ix_annotations_archived", table_name="annotations")
    op.drop_constraint(op.f("ck_annotations_archive"), "annotations", type_="check")
    op.drop_column("annotations", "archived_version")
    op.drop_column("annotations", "archived_at")
