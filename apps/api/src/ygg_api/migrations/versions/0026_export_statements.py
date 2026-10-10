"""Export statements (YGG1 1.3 §6.3, review finding R1-H1): the creating admin's signed statement
of an export's worker, destination, days and parameters, which export workers verify.

Revision ID: 0026
Revises: 0025
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0026"
down_revision: str | None = "0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("exports", sa.Column("statement", sa.LargeBinary(), nullable=True))
    op.add_column("exports", sa.Column("statement_signature", sa.LargeBinary(), nullable=True))


def downgrade() -> None:
    op.drop_column("exports", "statement_signature")
    op.drop_column("exports", "statement")
