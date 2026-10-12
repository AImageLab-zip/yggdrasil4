"""Interactive sessions (WP-86)

A job may be an interactive session (`specs/processor/api-v1.md` §6): `session` marks it;
`session_member_at` and `session_processor_at` record each side's one connection,
`session_seen_at` when the member's socket last recorded itself, and `session_ended_at` when the
session ended.

Revision ID: 0032
Revises: 0031
Create Date: 2026-10-12 01:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0032"
down_revision: str | None = "0031"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "jobs", sa.Column("session", sa.Boolean(), server_default="false", nullable=False)
    )
    for column in (
        "session_member_at",
        "session_processor_at",
        "session_seen_at",
        "session_ended_at",
    ):
        op.add_column("jobs", sa.Column(column, sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    for column in (
        "session_ended_at",
        "session_seen_at",
        "session_processor_at",
        "session_member_at",
    ):
        op.drop_column("jobs", column)
    op.drop_column("jobs", "session")
