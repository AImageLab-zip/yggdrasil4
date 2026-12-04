"""Imported annotations (spec §6, contracts 1.66.0): a dataset's own annotations brought in with
`ygg annotate`, a member's annotation named by its dataset (`dataset`) that is no reading. The
reader index leaves them out; a task, target, dataset and frame hold at most one live imported
annotation of the single types. A processor's annotations an import replaces can be superseded
(`superseded_by`, `superseded_at`): kept, left out by clients, restored by clearing them.

Revision ID: 0081
Revises: 0080
Create Date: 2026-12-04 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0081"
down_revision: str | None = "0080"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

READER_INDEX = "uq_annotations_user_reader"
READER_COLUMNS = ["task_id", "target_id", "author_user_id", "frame", "reading"]
READER_WHERE = (
    "deleted_at IS NULL AND author_user_id IS NOT NULL AND consensus IS NULL"
    " AND type NOT LIKE 'ygg.geometry.%'"
)
IMPORTED_INDEX = "uq_annotations_imported"


def _reader_index(where: str) -> None:
    op.drop_index(READER_INDEX, table_name="annotations")
    op.create_index(
        READER_INDEX,
        "annotations",
        READER_COLUMNS,
        unique=True,
        postgresql_where=sa.text(where),
        postgresql_nulls_not_distinct=True,
    )


def upgrade() -> None:
    op.add_column("annotations", sa.Column("dataset", sa.String(length=120), nullable=True))
    op.add_column("annotations", sa.Column("superseded_by", sa.String(length=120), nullable=True))
    op.add_column(
        "annotations", sa.Column("superseded_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_check_constraint(
        op.f("ck_annotations_superseded"),
        "annotations",
        "(superseded_by IS NULL) = (superseded_at IS NULL)"
        " AND (superseded_by IS NULL OR author_processor IS NOT NULL)",
    )
    op.create_check_constraint(
        op.f("ck_annotations_imported_by_member"),
        "annotations",
        "dataset IS NULL OR (author_user_id IS NOT NULL AND consensus IS NULL"
        " AND NOT correction AND NOT reference AND reading = 1)",
    )
    _reader_index(READER_WHERE.replace(" AND type", " AND dataset IS NULL AND type"))
    op.create_index(
        IMPORTED_INDEX,
        "annotations",
        ["task_id", "target_id", "dataset", "frame"],
        unique=True,
        postgresql_where=sa.text(
            "deleted_at IS NULL AND dataset IS NOT NULL AND type NOT LIKE 'ygg.geometry.%'"
        ),
        postgresql_nulls_not_distinct=True,
    )


def downgrade() -> None:
    # Imported annotations become their importers' readings: fails where an importer also holds
    # a live reading of the same task, target and frame.
    op.drop_index(IMPORTED_INDEX, table_name="annotations")
    _reader_index(READER_WHERE)
    op.drop_constraint(op.f("ck_annotations_imported_by_member"), "annotations", type_="check")
    op.drop_constraint(op.f("ck_annotations_superseded"), "annotations", type_="check")
    op.drop_column("annotations", "superseded_at")
    op.drop_column("annotations", "superseded_by")
    op.drop_column("annotations", "dataset")
