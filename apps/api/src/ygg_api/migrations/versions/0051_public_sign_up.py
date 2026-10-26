"""Public sign-up (spec §9): the account tier (`demo` for accounts that signed up on their own),
the `sign-up` code purpose and the proofs of work already spent.

Revision ID: 0051
Revises: 0050
Create Date: 2026-10-26 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0051"
down_revision: str | None = "0050"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "spent_proofs",
        sa.Column("digest", sa.LargeBinary(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("digest", name=op.f("pk_spent_proofs")),
    )
    op.add_column(
        "users",
        sa.Column(
            "tier",
            sa.Enum("standard", "demo", name="accounttier", native_enum=False, length=8),
            server_default="standard",
            nullable=False,
        ),
    )
    op.create_check_constraint(op.f("ck_users_tier"), "users", "tier IN ('standard', 'demo')")
    op.drop_constraint(op.f("ck_otp_challenges_purpose"), "otp_challenges", type_="check")
    op.create_check_constraint(
        op.f("ck_otp_challenges_purpose"),
        "otp_challenges",
        "purpose IN ('sign-in', 'verify-email', 'sign-up')",
    )


def downgrade() -> None:
    op.execute("DELETE FROM otp_challenges WHERE purpose = 'sign-up'")
    op.drop_constraint(op.f("ck_otp_challenges_purpose"), "otp_challenges", type_="check")
    op.create_check_constraint(
        op.f("ck_otp_challenges_purpose"),
        "otp_challenges",
        "purpose IN ('sign-in', 'verify-email')",
    )
    op.drop_constraint(op.f("ck_users_tier"), "users", type_="check")
    op.drop_column("users", "tier")
    op.drop_table("spent_proofs")
