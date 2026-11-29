"""Failed jobs an admin marked seen.

The project's "Needs attention" warning and the console's failed-jobs figure counted every failed
job of the week, and nothing dismissed them. An admin now marks failed (and expired) jobs seen:
when and by whom, plaintext metadata listed in spec §4. The warnings count only unseen ones.

Revision ID: 0078
Revises: 0077
Create Date: 2026-11-29 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0078"
down_revision: str | None = "0077"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("seen_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("jobs", sa.Column("seen_by", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_jobs_seen_by_users"),
        "jobs",
        "users",
        ["seen_by"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("fk_jobs_seen_by_users"), "jobs", type_="foreignkey")
    op.drop_column("jobs", "seen_by")
    op.drop_column("jobs", "seen_at")
