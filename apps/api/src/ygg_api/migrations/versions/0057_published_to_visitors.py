"""What a demo project shows its visitors (spec §4, §9): the tasks whose annotations are public
(`projects.public_tasks`), and the annotations an admin published (`annotations.published`).

Revision ID: 0057
Revises: 0056
Create Date: 2026-10-28 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0057"
down_revision: str | None = "0056"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "projects",
        sa.Column(
            "public_tasks",
            postgresql.ARRAY(sa.String(length=64)),
            server_default=sa.text("'{}'"),
            nullable=False,
        ),
    )
    op.add_column(
        "annotations",
        sa.Column("published", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("annotations", "published")
    op.drop_column("projects", "public_tasks")
