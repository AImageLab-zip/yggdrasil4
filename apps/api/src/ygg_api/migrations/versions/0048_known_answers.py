"""Known answers (spec §6, manifest `knownAnswers`): an admin's annotation of a gold item is
flagged `reference` when it is created.

Revision ID: 0048
Revises: 0047
Create Date: 2026-10-26 00:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0048"
down_revision: str | None = "0047"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "annotations",
        sa.Column("reference", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.create_check_constraint(
        op.f("ck_annotations_reference_by_member"),
        "annotations",
        "NOT reference OR (author_user_id IS NOT NULL AND consensus IS NULL AND NOT correction)",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_annotations_reference_by_member"), "annotations", type_="check")
    op.drop_column("annotations", "reference")
