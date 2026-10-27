"""Hidden repeat items (spec §4, §6, manifest `repeat`): a reader's second reading of an item is
an annotation of its own, `reading` 2, which the reader index includes, so a reader keeps one
annotation per task, target, frame and reading.

Revision ID: 0056
Revises: 0055
Create Date: 2026-10-27 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0056"
down_revision: str | None = "0055"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

INDEX = "uq_annotations_user_reader"
WHERE = (
    "deleted_at IS NULL AND author_user_id IS NOT NULL AND consensus IS NULL"
    " AND type NOT LIKE 'ygg.geometry.%'"
)


def _index(columns: list[str]) -> None:
    op.drop_index(INDEX, table_name="annotations")
    op.create_index(
        INDEX,
        "annotations",
        columns,
        unique=True,
        postgresql_where=sa.text(WHERE),
        postgresql_nulls_not_distinct=True,
    )


def upgrade() -> None:
    op.add_column(
        "annotations",
        sa.Column("reading", sa.SmallInteger(), server_default=sa.text("1"), nullable=False),
    )
    op.create_check_constraint(
        op.f("ck_annotations_reading"),
        "annotations",
        "reading = 1 OR (reading = 2 AND author_user_id IS NOT NULL AND consensus IS NULL"
        " AND NOT correction AND NOT reference)",
    )
    _index(["task_id", "target_id", "author_user_id", "frame", "reading"])


def downgrade() -> None:
    # Fails while a reader holds a live second reading beside their first.
    _index(["task_id", "target_id", "author_user_id", "frame"])
    op.drop_constraint(op.f("ck_annotations_reading"), "annotations", type_="check")
    op.drop_column("annotations", "reading")
