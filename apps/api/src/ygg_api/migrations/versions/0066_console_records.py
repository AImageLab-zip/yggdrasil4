"""Console records: removed plugins, request history, maintenance notes, missed windows

`plugin_removals` keeps what a removed catalog entry was (package ID, version, integrity, when
it was added and removed, by whom), so the instance audit chain's `plugin.remove` event still
resolves. `project_request_messages` is a project request's history: each ask, approval and
decline, the message emailed and who sent it (existing decisions are backfilled from the
request's last reply). `maintenance_windows` gets the operator's public `note` and the state
`missed` (a scheduled window no deploy began). `users.maintenance_dismissed` remembers the
window whose banner the account dismissed, on any device.

Revision ID: 0066
Revises: 0065
Create Date: 2026-11-21 10:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0066"
down_revision: str | None = "0065"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_STATES = "state IN ('scheduled', 'in-progress', 'done', 'failed', 'cancelled')"
NEW_STATES = "state IN ('scheduled', 'in-progress', 'done', 'failed', 'cancelled', 'missed')"


def upgrade() -> None:
    op.create_table(
        "plugin_removals",
        sa.Column("entry_id", sa.Uuid(), nullable=False),
        sa.Column("plugin_id", sa.String(length=128), nullable=False),
        sa.Column("version", sa.String(length=64), nullable=False),
        sa.Column("integrity", sa.String(length=71), nullable=False),
        sa.Column("added_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "removed_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("removed_by", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(
            ["removed_by"],
            ["users.id"],
            name=op.f("fk_plugin_removals_removed_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("entry_id", name=op.f("pk_plugin_removals")),
    )
    op.create_table(
        "project_request_messages",
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column(
            "kind",
            sa.Enum("ask", "approve", "decline", name="requestmessagekind", native_enum=False),
            nullable=False,
        ),
        sa.Column("message", sa.Text(), nullable=True),
        sa.Column("author_id", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.CheckConstraint(
            "kind IN ('ask', 'approve', 'decline')",
            name=op.f("ck_project_request_messages_kind"),
        ),
        sa.ForeignKeyConstraint(
            ["author_id"],
            ["users.id"],
            name=op.f("fk_project_request_messages_author_id_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["request_id"],
            ["project_requests.id"],
            name=op.f("fk_project_request_messages_request_id_project_requests"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_project_request_messages")),
    )
    op.create_index(
        op.f("ix_project_request_messages_request_id"),
        "project_request_messages",
        ["request_id"],
        unique=False,
    )
    # The last decision of each handled request, with the last message emailed. An approved
    # request whose last message was a question keeps it as an earlier step.
    op.execute(
        """
        INSERT INTO project_request_messages (id, request_id, kind, message, author_id, created_at)
        SELECT gen_random_uuid(), id, 'ask', reply, handled_by, coalesce(handled_at, updated_at)
        FROM project_requests
        WHERE reply IS NOT NULL AND status IN ('details-requested', 'approved')
        """
    )
    op.execute(
        """
        INSERT INTO project_request_messages (id, request_id, kind, message, author_id, created_at)
        SELECT gen_random_uuid(), id,
               CASE status WHEN 'approved' THEN 'approve' ELSE 'decline' END,
               CASE status WHEN 'declined' THEN reply END,
               handled_by, coalesce(handled_at, updated_at) + interval '1 microsecond'
        FROM project_requests
        WHERE status IN ('approved', 'declined')
        """
    )
    op.add_column(
        "maintenance_windows",
        sa.Column("note", sa.String(length=280), server_default="", nullable=False),
    )
    op.drop_constraint(op.f("ck_maintenance_windows_state"), "maintenance_windows", type_="check")
    op.create_check_constraint(
        op.f("ck_maintenance_windows_state"), "maintenance_windows", NEW_STATES
    )
    op.add_column("users", sa.Column("maintenance_dismissed", sa.Uuid(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "maintenance_dismissed")
    op.execute("UPDATE maintenance_windows SET state = 'cancelled' WHERE state = 'missed'")
    op.drop_constraint(op.f("ck_maintenance_windows_state"), "maintenance_windows", type_="check")
    op.create_check_constraint(
        op.f("ck_maintenance_windows_state"), "maintenance_windows", OLD_STATES
    )
    op.drop_column("maintenance_windows", "note")
    op.drop_index(
        op.f("ix_project_request_messages_request_id"), table_name="project_request_messages"
    )
    op.drop_table("project_request_messages")
    op.drop_table("plugin_removals")
