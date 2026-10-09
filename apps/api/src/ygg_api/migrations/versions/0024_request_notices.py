"""Superadmins' request notices (WP-75)

`users.request_notices`: whether a superadmin is emailed about new project requests (on by
default, each account opts out); `users.requests_seen_at`: when they last opened the requests
inbox, which the console's unread count starts from. Both plaintext account settings (spec §4).

Revision ID: 0024
Revises: 0023
Create Date: 2026-10-09 14:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0024"
down_revision: str | None = "0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("request_notices", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.add_column("users", sa.Column("requests_seen_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "requests_seen_at")
    op.drop_column("users", "request_notices")
