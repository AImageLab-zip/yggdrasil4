"""Records the server signs in an open project's log (specs/ygg1 1.11): an `escrow-admission`
has no signing account, so `signed_log.signer_id` is empty for it, and only for it.

Revision ID: 0058
Revises: 0057
Create Date: 2026-10-29 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0058"
down_revision: str | None = "0057"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column("signed_log", "signer_id", existing_type=sa.Uuid(), nullable=True)
    op.create_check_constraint(
        op.f("ck_signed_log_signer_unless_server"),
        "signed_log",
        "(signer_id IS NULL) = (type = 'escrow-admission')",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_signed_log_signer_unless_server"), "signed_log", type_="check")
    op.execute("DELETE FROM signed_log WHERE signer_id IS NULL")
    op.alter_column("signed_log", "signer_id", existing_type=sa.Uuid(), nullable=False)
