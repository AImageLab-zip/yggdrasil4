"""Audit events: a plaintext note

`audit_events.note` holds what a superadmin wrote with an action, such as the reason for a
project's status change. It is hashed (event encoding version 2, `ygg_api/audit.py`) and listed
in spec §4 (Audit event row). Events without a note keep encoding version 1.

Revision ID: 0066
Revises: 0065
Create Date: 2026-11-21 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0066"
down_revision: str | None = "0065"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("audit_events", sa.Column("note", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("audit_events", "note")
