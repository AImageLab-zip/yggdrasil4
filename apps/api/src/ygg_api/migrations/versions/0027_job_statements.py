"""Job statements and output statement hashes (YGG1 1.3 §6.2, §6.3; review finding R1-M3): the
triggering member's signed statement of a job, which processors verify, and on each processor
output the SHA-256 of the statement its version 2 signature binds.

Revision ID: 0027
Revises: 0026
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0027"
down_revision: str | None = "0026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("statement", sa.LargeBinary(), nullable=True))
    op.add_column("jobs", sa.Column("statement_signature", sa.LargeBinary(), nullable=True))
    op.add_column(
        "annotation_revisions", sa.Column("statement_hash", sa.LargeBinary(), nullable=True)
    )
    op.add_column("assets", sa.Column("statement_hash", sa.LargeBinary(), nullable=True))


def downgrade() -> None:
    op.drop_column("assets", "statement_hash")
    op.drop_column("annotation_revisions", "statement_hash")
    op.drop_column("jobs", "statement_signature")
    op.drop_column("jobs", "statement")
