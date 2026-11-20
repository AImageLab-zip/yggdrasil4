"""Processors: when each last reached the server

`processors.last_seen_at` is stamped, at most once a minute, by a request with the processor's
token (claims, heartbeats, uploads) and by a signed claim of its registrations. Members see from
it whether anything picks up a processor's jobs. Plaintext metadata (spec §4, Processor row).

Revision ID: 0065
Revises: 0064
Create Date: 2026-11-20 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0065"
down_revision: str | None = "0064"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "processors", sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("processors", "last_seen_at")
