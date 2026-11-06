"""Plugin packages with files (contracts 1.52.0): a catalog plugin's message catalogs and images,
stored beside its module and served from the app's origin.

Revision ID: 0060
Revises: 0059
Create Date: 2026-11-06 10:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0060"
down_revision: str | None = "0059"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "plugin_files",
        sa.Column("entry_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("content_type", sa.String(length=40), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("integrity", sa.String(length=71), nullable=False),
        sa.ForeignKeyConstraint(
            ["entry_id"],
            ["plugin_catalog.id"],
            name=op.f("fk_plugin_files_entry_id_plugin_catalog"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("entry_id", "name", name=op.f("pk_plugin_files")),
    )


def downgrade() -> None:
    op.drop_table("plugin_files")
