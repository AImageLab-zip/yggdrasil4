"""Members of server-encrypted projects no longer need keys of their own

Owner decision of 23 December 2026: in a server-encrypted project the server holds each member's
identity (`projects.identities`), so nobody there needs a data password. Nothing moves here: a
member's identity changes the first time their updated app asks for it, and the app of somebody who
has not updated goes on with the account's keys.

Revision ID: 0091
Revises: 0090
Create Date: 2026-12-23 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0091"
down_revision: str | None = "0090"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("memberships", sa.Column("held_x25519", sa.LargeBinary()))
    op.add_column("memberships", sa.Column("held_ed25519", sa.LargeBinary()))
    op.add_column(
        "memberships",
        sa.Column("held_generation", sa.Integer(), server_default="0", nullable=False),
    )
    op.add_column(
        "memberships",
        sa.Column("held_resets", sa.Integer(), server_default="0", nullable=False),
    )
    op.add_column(
        "users", sa.Column("second_step_resets", sa.Integer(), server_default="0", nullable=False)
    )
    op.create_check_constraint(
        op.f("ck_memberships_held_together"),
        "memberships",
        "(held_x25519 IS NULL) = (held_ed25519 IS NULL)",
    )


def downgrade() -> None:
    # The logs go on naming the server-held identities of whoever moved: only an admin's app of the
    # earlier release, or the server's `member-key` records, would bind the account's keys again.
    op.drop_constraint(op.f("ck_memberships_held_together"), "memberships", type_="check")
    op.drop_column("users", "second_step_resets")
    for column in ("held_resets", "held_generation", "held_ed25519", "held_x25519"):
        op.drop_column("memberships", column)
