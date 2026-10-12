"""Masks of video frames (WP-87)

A labelmap annotation of a video names the frame its mask lies on (`annotations.frame`, the
envelope's `frame`); the reader and consensus indexes include it, nulls not distinct, so a reader
keeps one mask per task, target and frame, and every other annotation stays one per task and
target as before.

Revision ID: 0033
Revises: 0032
Create Date: 2026-10-12 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0033"
down_revision: str | None = "0032"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SINGLE = "type NOT LIKE 'ygg.geometry.%'"
INDEXES = (
    (
        "uq_annotations_user_reader",
        ["task_id", "target_id", "author_user_id"],
        "deleted_at IS NULL AND author_user_id IS NOT NULL AND consensus IS NULL",
    ),
    (
        "uq_annotations_processor_reader",
        ["task_id", "target_id", "author_processor"],
        "deleted_at IS NULL AND author_processor IS NOT NULL",
    ),
    (
        "uq_annotations_consensus",
        ["task_id", "target_id"],
        "deleted_at IS NULL AND consensus IS NOT NULL",
    ),
)


def _indexes(frame: bool) -> None:
    for name, columns, where in INDEXES:
        op.drop_index(name, table_name="annotations")
        condition = sa.text(f"{where} AND {SINGLE}")
        if frame:
            op.create_index(
                name,
                "annotations",
                [*columns, "frame"],
                unique=True,
                postgresql_where=condition,
                postgresql_nulls_not_distinct=True,
            )
        else:
            op.create_index(name, "annotations", columns, unique=True, postgresql_where=condition)


def upgrade() -> None:
    op.add_column("annotations", sa.Column("frame", sa.Integer(), nullable=True))
    op.create_check_constraint(
        op.f("ck_annotations_frame"), "annotations", "frame IS NULL OR frame >= 0"
    )
    _indexes(frame=True)


def downgrade() -> None:
    # Fails while a reader holds masks of several frames of one video.
    _indexes(frame=False)
    op.drop_constraint(op.f("ck_annotations_frame"), "annotations", type_="check")
    op.drop_column("annotations", "frame")
