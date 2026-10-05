"""Asset purges (WP-32)

`assets.purged_at` records when the purge deleted a tombstoned asset's object; a partial index
lists the assets still to purge, and a GIN index on `annotation_revisions.assets` finds the
derived assets no live annotation references.

Revision ID: 0010
Revises: 0009
Create Date: 2026-10-05 10:22:47.269786
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index(
        "ix_annotation_revisions_assets",
        "annotation_revisions",
        ["assets"],
        unique=False,
        postgresql_using="gin",
    )
    op.add_column("assets", sa.Column("purged_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index(
        "ix_assets_unpurged",
        "assets",
        ["deleted_at"],
        unique=False,
        postgresql_where="deleted_at IS NOT NULL AND purged_at IS NULL",
    )


def downgrade() -> None:
    op.drop_index(
        "ix_assets_unpurged",
        table_name="assets",
        postgresql_where="deleted_at IS NOT NULL AND purged_at IS NULL",
    )
    op.drop_column("assets", "purged_at")
    op.drop_index(
        "ix_annotation_revisions_assets", table_name="annotation_revisions", postgresql_using="gin"
    )
