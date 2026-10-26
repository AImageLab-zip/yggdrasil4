"""Open projects, which are not end-to-end encrypted (spec §8): the project's flag, mirroring its
log's `escrow` record, and each epoch's key sealed to the server's escrow key.

Revision ID: 0050
Revises: 0049
Create Date: 2026-10-26 05:45:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0050"
down_revision: str | None = "0049"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "projects", sa.Column("open", sa.Boolean(), server_default=sa.false(), nullable=False)
    )
    op.add_column("key_epochs", sa.Column("escrow", sa.LargeBinary(), nullable=True))


def downgrade() -> None:
    op.drop_column("key_epochs", "escrow")
    op.drop_column("projects", "open")
