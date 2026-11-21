"""Processors: pairing codes

`processor_pairings` holds the short codes an admin makes for a processor or export worker that
another institution runs: a keyed hash of the code, its expiry, then the descriptor bytes and
public keys the processor sent with it, the registration the admin made from them and the
project's root handed back. Plaintext metadata (spec §4, Processor pairing row); expired rows are
deleted. Numbered after the other packages' 0066 and 0067: renumber on integration.

Revision ID: 0068
Revises: 0065
Create Date: 2026-11-21 03:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0068"
down_revision: str | None = "0065"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "processor_pairings",
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column(
            "kind",
            sa.Enum("processor", "export-worker", name="processorkind", native_enum=False),
            nullable=False,
        ),
        sa.Column("code_hash", sa.LargeBinary(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("redeemed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("descriptor_bytes", sa.LargeBinary(), nullable=True),
        sa.Column("x25519_public", sa.LargeBinary(), nullable=True),
        sa.Column("ed25519_public", sa.LargeBinary(), nullable=True),
        sa.Column("processor_id", sa.Uuid(), nullable=True),
        sa.Column("root", sa.LargeBinary(), nullable=True),
        sa.Column("collected_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.CheckConstraint(
            "kind IN ('processor', 'export-worker')", name=op.f("ck_processor_pairings_kind")
        ),
        sa.CheckConstraint(
            "(x25519_public IS NULL) = (ed25519_public IS NULL)",
            name=op.f("ck_processor_pairings_keys_together"),
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_processor_pairings_created_by_users"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["processor_id"],
            ["processors.id"],
            name=op.f("fk_processor_pairings_processor_id_processors"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_processor_pairings_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_processor_pairings")),
        sa.UniqueConstraint("code_hash", name=op.f("uq_processor_pairings_code_hash")),
    )
    op.create_index(
        op.f("ix_processor_pairings_expires_at"), "processor_pairings", ["expires_at"], unique=False
    )
    op.create_index(
        op.f("ix_processor_pairings_project_id"), "processor_pairings", ["project_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_processor_pairings_project_id"), table_name="processor_pairings")
    op.drop_index(op.f("ix_processor_pairings_expires_at"), table_name="processor_pairings")
    op.drop_table("processor_pairings")
