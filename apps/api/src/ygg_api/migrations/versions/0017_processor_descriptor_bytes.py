"""Processor descriptor bytes (WP-48)

A registration may carry the descriptor file's exact bytes, which the server checks against the
signed record's SHA-256 and stores (plaintext, spec §4) so that members' clients can check the
descriptor they display. Registrations made before keep NULL; clients flag them as unverified.

Revision ID: 0017
Revises: 0016
Create Date: 2026-10-07 09:26:55.194028
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("processors", sa.Column("descriptor_bytes", sa.LargeBinary(), nullable=True))


def downgrade() -> None:
    op.drop_column("processors", "descriptor_bytes")
