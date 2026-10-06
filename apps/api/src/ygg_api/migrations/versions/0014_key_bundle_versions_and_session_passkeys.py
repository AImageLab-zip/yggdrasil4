"""Kept key bundles and the passkey that opened a session (WP-43)

`key_bundle_versions` keeps an account's last few keys before each signed change (specs/ygg1
§11.5), for `ygg-admin restore-keys`: public keys and ciphertext, as `users` and `key_slots`
hold them. `sessions.passkey_id` names the passkey a session was opened with, so deleting the
passkey ends those sessions (review finding L11); sessions opened before have none.

Revision ID: 0014
Revises: 0013
Create Date: 2026-10-06 16:48:15.439410
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "key_bundle_versions",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("x25519_public", sa.LargeBinary(), nullable=False),
        sa.Column("ed25519_public", sa.LargeBinary(), nullable=False),
        sa.Column("key_bundle", sa.LargeBinary(), nullable=False),
        sa.Column("slots", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_key_bundle_versions_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_key_bundle_versions")),
    )
    op.create_index(
        op.f("ix_key_bundle_versions_user_id"), "key_bundle_versions", ["user_id"], unique=False
    )
    op.add_column("sessions", sa.Column("passkey_id", sa.Uuid(), nullable=True))
    op.create_index(op.f("ix_sessions_passkey_id"), "sessions", ["passkey_id"], unique=False)
    op.create_foreign_key(
        op.f("fk_sessions_passkey_id_passkeys"),
        "sessions",
        "passkeys",
        ["passkey_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("fk_sessions_passkey_id_passkeys"), "sessions", type_="foreignkey")
    op.drop_index(op.f("ix_sessions_passkey_id"), table_name="sessions")
    op.drop_column("sessions", "passkey_id")
    op.drop_index(op.f("ix_key_bundle_versions_user_id"), table_name="key_bundle_versions")
    op.drop_table("key_bundle_versions")
