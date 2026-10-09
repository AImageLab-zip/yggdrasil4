"""Guide state per account (WP-77)

`users.guide_tours`: the first-run tour keys an account was offered (`projects`,
`project.admin`, …); `users.guide_news`: the last "what's new" entry it saw. Plaintext account
settings (spec §4), so the guides offer a tour once per account rather than once per device.

Revision ID: 0025
Revises: 0024
Create Date: 2026-10-09 17:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0025"
down_revision: str | None = "0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column(
            "guide_tours",
            postgresql.ARRAY(sa.String(length=64)),
            server_default="{}",
            nullable=False,
        ),
    )
    op.add_column("users", sa.Column("guide_news", sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "guide_news")
    op.drop_column("users", "guide_tours")
