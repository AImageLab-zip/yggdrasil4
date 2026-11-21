"""Sessions: the device slot the session's browser holds

`sessions.device_slot_id` (none for every existing session) is the ID of the account's device
slot that the session's browser holds, as the browser reports it, so "Your devices" lists each
browser once and its Remove both signs it out and forgets its key; listed in spec §4 (User
account, sessions).

Revision ID: 0075
Revises: 0074
Create Date: 2026-11-21 23:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0075"
down_revision: str | None = "0074"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("sessions", sa.Column("device_slot_id", sa.Uuid(), nullable=True))


def downgrade() -> None:
    op.drop_column("sessions", "device_slot_id")
