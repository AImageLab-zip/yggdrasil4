"""Maintenance windows and activity hours (architecture §42)

`maintenance_windows` holds the announced downtime of deploys: when, how long, state, the
operator's reason and who scheduled it. `activity_hours` records which accounts used the
instance in each UTC hour (kept 56 days), so superadmins can pick a quiet time.

Revision ID: 0061
Revises: 0060
Create Date: 2026-11-07 20:02:00.295317
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0061"
down_revision: str | None = "0060"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "activity_hours",
        sa.Column("hour", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_activity_hours_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("hour", "user_id", name=op.f("pk_activity_hours")),
    )
    op.create_table(
        "maintenance_windows",
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("duration_minutes", sa.Integer(), nullable=False),
        sa.Column(
            "state",
            sa.Enum(
                "scheduled",
                "in-progress",
                "done",
                "failed",
                "cancelled",
                name="maintenancestate",
                native_enum=False,
            ),
            nullable=False,
        ),
        sa.Column("reason", sa.String(length=500), nullable=False),
        sa.Column("began_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "state IN ('scheduled', 'in-progress', 'done', 'failed', 'cancelled')",
            name=op.f("ck_maintenance_windows_state"),
        ),
        sa.CheckConstraint(
            "duration_minutes BETWEEN 1 AND 240",
            name=op.f("ck_maintenance_windows_duration_minutes"),
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_maintenance_windows_created_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_maintenance_windows")),
    )
    op.create_index(
        op.f("ix_maintenance_windows_state"), "maintenance_windows", ["state"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_maintenance_windows_state"), table_name="maintenance_windows")
    op.drop_table("maintenance_windows")
    op.drop_table("activity_hours")
