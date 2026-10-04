"""Several shapes per reader: geometry annotations leave the one-per-reader indexes

Each annotation of a geometry type (`ygg.geometry.*`) is one shape, and a reader draws as many as
a target needs, so the partial unique indexes of one live annotation per task, target and reader
no longer cover those types.

Revision ID: 0007
Revises: 0006
Create Date: 2026-10-04 21:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SINGLE = "type NOT LIKE 'ygg.geometry.%'"
INDEXES = (
    ("uq_annotations_user_reader", "author_user_id"),
    ("uq_annotations_processor_reader", "author_processor"),
)


def _replace(single: bool) -> None:
    for name, author in INDEXES:
        op.drop_index(name, table_name="annotations")
        where = f"deleted_at IS NULL AND {author} IS NOT NULL"
        op.create_index(
            name,
            "annotations",
            ["task_id", "target_id", author],
            unique=True,
            postgresql_where=sa.text(f"{where} AND {SINGLE}" if single else where),
        )


def upgrade() -> None:
    _replace(single=True)


def downgrade() -> None:
    # Fails while a reader keeps several live shapes of one task on one target.
    _replace(single=False)
