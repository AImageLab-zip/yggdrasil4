"""Sign-in by email code only (WP-108, YGG1 1.4): recovery-code slots are withdrawn, devices
approve each other (``device_approvals``), and accounts note when their keys were replaced.

There is no compatibility path (owner decision): recovery slots are deleted, so a bundle that
had only one no longer opens, and its owner starts over.

Revision ID: 0029
Revises: 0028
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0029"
down_revision: str | None = "0028"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("DELETE FROM key_slots WHERE kind = 'recovery'")
    op.drop_constraint(op.f("ck_key_slots_kind"), "key_slots", type_="check")
    op.create_check_constraint(
        op.f("ck_key_slots_kind"), "key_slots", "kind IN ('passkey-prf', 'device')"
    )
    op.add_column("users", sa.Column("keys_replaced_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("keys_replaced_session", sa.Uuid(), nullable=True))
    op.create_table(
        "device_approvals",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("session_id", sa.Uuid(), nullable=False),
        sa.Column("code", sa.String(length=16), nullable=False),
        sa.Column("commitment", sa.LargeBinary(), nullable=False),
        sa.Column("nonce", sa.LargeBinary(), nullable=True),
        sa.Column("approver_session_id", sa.Uuid(), nullable=True),
        sa.Column("public_key", sa.LargeBinary(), nullable=True),
        sa.Column("wrapped", sa.LargeBinary(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["approver_session_id"],
            ["sessions.id"],
            name=op.f("fk_device_approvals_approver_session_id_sessions"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["session_id"],
            ["sessions.id"],
            name=op.f("fk_device_approvals_session_id_sessions"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_device_approvals_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_device_approvals")),
        sa.UniqueConstraint("user_id", "code", name=op.f("uq_device_approvals_user_id")),
    )
    op.create_index(
        op.f("ix_device_approvals_user_id"), "device_approvals", ["user_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_device_approvals_user_id"), table_name="device_approvals")
    op.drop_table("device_approvals")
    op.drop_column("users", "keys_replaced_session")
    op.drop_column("users", "keys_replaced_at")
    op.drop_constraint(op.f("ck_key_slots_kind"), "key_slots", type_="check")
    op.create_check_constraint(
        op.f("ck_key_slots_kind"), "key_slots", "kind IN ('recovery', 'passkey-prf', 'device')"
    )
