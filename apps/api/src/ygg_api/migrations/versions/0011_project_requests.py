"""Project requests (WP-32b)

`project_requests` holds the public request form (spec §16) and the superadmin's handling of
it: status, who handled it and when, the latest message emailed, and the shell approval created.

Revision ID: 0011
Revises: 0010
Create Date: 2026-10-05 11:08:50.189249
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "project_requests",
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("requester_name", sa.String(length=200), nullable=False),
        sa.Column("institution", sa.String(length=200), nullable=False),
        sa.Column("project_title", sa.String(length=200), nullable=False),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column("modalities", sa.ARRAY(sa.String(length=100)), nullable=False),
        sa.Column("data_volume", sa.String(length=200), nullable=False),
        sa.Column("annotators", sa.Integer(), nullable=False),
        sa.Column(
            "ethics",
            sa.Enum("approved", "pending", "not-required", name="ethicsstatus", native_enum=False),
            nullable=False,
        ),
        sa.Column("duration", sa.String(length=200), nullable=False),
        sa.Column(
            "support",
            sa.Enum("hosted", "on-prem", name="support", native_enum=False),
            nullable=False,
        ),
        sa.Column(
            "status",
            sa.Enum(
                "pending",
                "details-requested",
                "approved",
                "declined",
                name="requeststatus",
                native_enum=False,
            ),
            nullable=False,
        ),
        sa.Column("handled_by", sa.Uuid(), nullable=True),
        sa.Column("handled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reply", sa.Text(), nullable=True),
        sa.Column("project_id", sa.Uuid(), nullable=True),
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
            "ethics IN ('approved', 'pending', 'not-required')",
            name=op.f("ck_project_requests_ethics"),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'details-requested', 'approved', 'declined')",
            name=op.f("ck_project_requests_status"),
        ),
        sa.CheckConstraint(
            "support IN ('hosted', 'on-prem')", name=op.f("ck_project_requests_support")
        ),
        sa.ForeignKeyConstraint(
            ["handled_by"],
            ["users.id"],
            name=op.f("fk_project_requests_handled_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_project_requests_project_id_projects"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_project_requests")),
    )
    op.create_index(op.f("ix_project_requests_email"), "project_requests", ["email"], unique=False)
    op.create_index(
        op.f("ix_project_requests_status"), "project_requests", ["status"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_project_requests_status"), table_name="project_requests")
    op.drop_index(op.f("ix_project_requests_email"), table_name="project_requests")
    op.drop_table("project_requests")
