"""The account profile (given and family name, affiliation type, institution) and the
research-use terms each account accepted, by version (spec §4, §9).

Revision ID: 0049
Revises: 0048
Create Date: 2026-10-26 02:52:34.090097
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0049"
down_revision: str | None = "0048"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "terms_acceptances",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("version", sa.String(length=32), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_terms_acceptances_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", "version", name=op.f("pk_terms_acceptances")),
    )
    op.add_column("users", sa.Column("given_name", sa.String(length=100), nullable=True))
    op.add_column("users", sa.Column("family_name", sa.String(length=100), nullable=True))
    op.add_column("users", sa.Column("affiliation", sa.String(length=16), nullable=True))
    op.add_column("users", sa.Column("institution", sa.String(length=200), nullable=True))
    op.add_column("users", sa.Column("terms_version", sa.String(length=32), nullable=True))
    op.add_column(
        "users", sa.Column("terms_accepted_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_check_constraint(
        op.f("ck_users_affiliation"),
        "users",
        "affiliation IN ('research', 'company', 'student', 'clinical')",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_users_affiliation"), "users", type_="check")
    op.drop_column("users", "terms_accepted_at")
    op.drop_column("users", "terms_version")
    op.drop_column("users", "institution")
    op.drop_column("users", "affiliation")
    op.drop_column("users", "family_name")
    op.drop_column("users", "given_name")
    op.drop_table("terms_acceptances")
