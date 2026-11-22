"""Sessions: whether an operator ended a session

`sessions.revoked_by_operator` (false for every existing session) lets the next refresh of a
session a superadmin or `ygg-admin` ended answer `session-ended-by-operator`, so the sign-in page
tells the person why; listed in spec §4 (User account, sessions).

Revision ID: 0074
Revises: 0073
Create Date: 2026-11-21 22:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0074"
down_revision: str | None = "0073"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "sessions",
        sa.Column("revoked_by_operator", sa.Boolean(), server_default=sa.false(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("sessions", "revoked_by_operator")
