"""Processors the installation runs (owner decision of 4 November 2026, specs/ygg1 1.12): a
catalog entry may name the public keys of the processor the installation runs for it, and
processors collect their registrations' tokens with a signed claim, whose time each key's last
accepted claim must precede.

Revision ID: 0059
Revises: 0058
Create Date: 2026-11-04 16:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0059"
down_revision: str | None = "0058"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("processor_catalog", sa.Column("x25519_public", sa.LargeBinary(), nullable=True))
    op.add_column("processor_catalog", sa.Column("ed25519_public", sa.LargeBinary(), nullable=True))
    op.create_check_constraint(
        op.f("ck_processor_catalog_keys_together"),
        "processor_catalog",
        "(x25519_public IS NULL) = (ed25519_public IS NULL)",
    )
    op.create_table(
        "processor_claims",
        sa.Column("ed25519_public", sa.LargeBinary(), nullable=False),
        sa.Column("last_time", sa.BigInteger(), nullable=False),
        sa.PrimaryKeyConstraint("ed25519_public", name=op.f("pk_processor_claims")),
    )
    op.create_index(
        op.f("ix_processors_ed25519_public"), "processors", ["ed25519_public"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_processors_ed25519_public"), table_name="processors")
    op.drop_table("processor_claims")
    op.drop_constraint(
        op.f("ck_processor_catalog_keys_together"), "processor_catalog", type_="check"
    )
    op.drop_column("processor_catalog", "ed25519_public")
    op.drop_column("processor_catalog", "x25519_public")
