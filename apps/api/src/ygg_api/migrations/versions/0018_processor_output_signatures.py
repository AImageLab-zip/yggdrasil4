"""Processor output signatures (WP-49)

Processors sign every object they write (YGG1 1.1, specs/ygg1 §6.2): derived assets, annotation
payloads and job log lines (failure details keep theirs in `jobs.error`). The server stores each
signature with its object (plaintext, spec §4) and returns it; members' clients verify it. Objects
written before keep NULL, which clients show as unverifiable.

Revision ID: 0018
Revises: 0017
Create Date: 2026-10-07 10:02:19.273279
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("annotation_revisions", sa.Column("signature", sa.LargeBinary(), nullable=True))
    op.add_column("assets", sa.Column("signature", sa.LargeBinary(), nullable=True))
    op.add_column("job_logs", sa.Column("signature", sa.LargeBinary(), nullable=True))


def downgrade() -> None:
    op.drop_column("job_logs", "signature")
    op.drop_column("assets", "signature")
    op.drop_column("annotation_revisions", "signature")
