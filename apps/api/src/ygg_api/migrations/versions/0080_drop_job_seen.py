"""Failed jobs no longer marked seen.

Owner decision of 3 December 2026: failed jobs raise no warning anywhere (Home, the processors
page, the pipeline, the workspace, the console); they show only beside the job in the jobs list.
Marking them seen (migration 0078) had no other purpose, so its columns go. Past `job.seen`
audit entries stay.

Revision ID: 0080
Revises: 0079
Create Date: 2026-12-03 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0080"
down_revision: str | None = "0079"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(op.f("fk_jobs_seen_by_users"), "jobs", type_="foreignkey")
    op.drop_column("jobs", "seen_by")
    op.drop_column("jobs", "seen_at")


def downgrade() -> None:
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
