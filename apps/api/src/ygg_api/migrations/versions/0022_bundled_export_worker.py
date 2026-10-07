"""The hosting server's export worker (WP-54e)

`bundled_export_worker` holds what the bundled export worker announced with the instance token:
its public keys, its descriptor (plaintext, spec §4) and when. One row at most.

Revision ID: 0022
Revises: 0021
Create Date: 2026-10-08 09:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0022"
down_revision: str | None = "0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "bundled_export_worker",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("x25519_public", sa.LargeBinary(), nullable=False),
        sa.Column("ed25519_public", sa.LargeBinary(), nullable=False),
        sa.Column("descriptor", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("descriptor_bytes", sa.LargeBinary(), nullable=False),
        sa.Column("version", sa.String(length=64), nullable=False),
        sa.Column("keys_since", sa.DateTime(timezone=True), nullable=False),
        sa.Column("announced_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("id = 1", name=op.f("ck_bundled_export_worker_one_row")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_bundled_export_worker")),
    )


def downgrade() -> None:
    op.drop_table("bundled_export_worker")
