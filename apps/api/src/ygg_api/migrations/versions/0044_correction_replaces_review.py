"""Correction replaces review (spec §6): annotations are `draft`, `submitted` or `proposal`.

Accepted and rejected annotations become `submitted`, except a processor's rejected output, which
becomes a `proposal` again: nobody made it an answer. Their revisions, which never change, keep
the status they were written with, and the audit log keeps every verdict with its reason, so the
review columns go, with the members' reviewer flag. A correction (`annotations.correction`) is a
member's annotation derived from other members' submitted ones, which the reader counts leave out.

Revision ID: 0044
Revises: 0043
Create Date: 2026-10-25 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0044"
down_revision: str | None = "0043"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE annotations SET status = 'proposal'"
        " WHERE status = 'rejected' AND author_processor IS NOT NULL"
    )
    op.execute(
        "UPDATE annotations SET status = 'submitted' WHERE status IN ('accepted', 'rejected')"
    )
    op.drop_constraint(op.f("ck_annotations_status"), "annotations", type_="check")
    op.create_check_constraint(
        op.f("ck_annotations_status"),
        "annotations",
        "status IN ('draft', 'submitted', 'proposal')",
    )
    op.drop_constraint(op.f("fk_annotations_reviewer_id_users"), "annotations", type_="foreignkey")
    op.drop_column("annotations", "reviewer_id")
    op.drop_column("annotations", "reviewed_at")
    op.drop_column("annotations", "review_reason")
    op.add_column(
        "annotations",
        sa.Column("correction", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.create_check_constraint(
        op.f("ck_annotations_correction_by_member"),
        "annotations",
        "NOT correction OR (author_user_id IS NOT NULL AND consensus IS NULL)",
    )
    op.drop_column("memberships", "reviewer")


def downgrade() -> None:
    op.add_column(
        "memberships",
        sa.Column("reviewer", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.alter_column("memberships", "reviewer", server_default=None)
    op.drop_constraint(op.f("ck_annotations_correction_by_member"), "annotations", type_="check")
    op.drop_column("annotations", "correction")
    op.add_column(
        "annotations",
        sa.Column(
            "review_reason", sa.dialects.postgresql.JSONB(astext_type=sa.Text()), nullable=True
        ),
    )
    op.add_column(
        "annotations", sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column("annotations", sa.Column("reviewer_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_annotations_reviewer_id_users"), "annotations", "users", ["reviewer_id"], ["id"]
    )
    op.drop_constraint(op.f("ck_annotations_status"), "annotations", type_="check")
    op.create_check_constraint(
        op.f("ck_annotations_status"),
        "annotations",
        "status IN ('draft', 'submitted', 'accepted', 'rejected', 'proposal')",
    )
