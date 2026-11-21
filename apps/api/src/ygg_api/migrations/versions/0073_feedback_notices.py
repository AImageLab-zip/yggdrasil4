"""Users: superadmins may turn off the new-feedback email

`users.feedback_notices` (on by default, so every existing superadmin keeps getting the email)
is a superadmin's own console setting, like `request_notices`, listed in spec §4 (User account).

Revision ID: 0073
Revises: 0072
Create Date: 2026-11-21 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0073"
down_revision: str | None = "0072"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("feedback_notices", sa.Boolean(), server_default=sa.true(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("users", "feedback_notices")
