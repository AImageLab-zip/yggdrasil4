"""Annotation deletions (spec §4, §12): the revision a member deleted an annotation at, and the
annotation session they deleted it in, so deleting or restoring that session brings it back.

Revision ID: 0055
Revises: 0054
Create Date: 2026-10-27 10:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0055"
down_revision: str | None = "0054"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "annotation_deletions",
        sa.Column("annotation_id", sa.Uuid(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("session_id", sa.Uuid(), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["annotation_id"],
            ["annotations.id"],
            name=op.f("fk_annotation_deletions_annotation_id_annotations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["session_id"],
            ["annotation_sessions.id"],
            name=op.f("fk_annotation_deletions_session_id_annotation_sessions"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_annotation_deletions_user_id_users")
        ),
        sa.PrimaryKeyConstraint("annotation_id", "revision", name=op.f("pk_annotation_deletions")),
    )
    op.create_index(
        op.f("ix_annotation_deletions_session_id"),
        "annotation_deletions",
        ["session_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_annotation_deletions_session_id"), table_name="annotation_deletions")
    op.drop_table("annotation_deletions")
