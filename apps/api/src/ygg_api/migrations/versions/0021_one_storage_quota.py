"""One storage quota: export archives count against the storage quota (WP-54c follow-up)

The owner's decision on WP-54c: a project has one storage quota, which its live assets and its
live `host` export archives share; the separate export quota goes.

Revision ID: 0021
Revises: 0020
Create Date: 2026-10-07 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_column("projects", "quota_export_bytes")


def downgrade() -> None:
    op.add_column("projects", sa.Column("quota_export_bytes", sa.BigInteger(), nullable=True))
    op.execute("UPDATE projects SET quota_export_bytes = quota_storage_bytes")
    op.alter_column("projects", "quota_export_bytes", nullable=False)
