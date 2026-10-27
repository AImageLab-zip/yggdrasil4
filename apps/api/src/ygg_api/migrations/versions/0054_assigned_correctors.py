"""Assigned correctors: an item assignment's stage, `reader` or `corrector` (manifest
`split.correctors`).

Revision ID: 0054
Revises: 0053
Create Date: 2026-10-27 10:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0054"
down_revision: str | None = "0053"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "item_assignments",
        sa.Column("stage", sa.String(length=16), server_default="reader", nullable=False),
    )
    op.create_check_constraint(
        op.f("ck_item_assignments_stage"),
        "item_assignments",
        "stage IN ('reader', 'corrector')",
    )


def downgrade() -> None:
    op.execute("DELETE FROM item_assignments WHERE stage = 'corrector'")
    # The splits are recomputed without correctors on their next use.
    op.execute("UPDATE task_splits SET fingerprint = ''")
    op.drop_constraint(op.f("ck_item_assignments_stage"), "item_assignments", type_="check")
    op.drop_column("item_assignments", "stage")
