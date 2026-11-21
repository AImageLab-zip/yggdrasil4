"""Key slots: a plaintext label

`key_slots.label` names the browser and system a `device` slot was made on (such as
"Chrome · Linux"), so a person can tell their devices apart and remove a lost one. It is display
only: not part of the signed bundle change (specs/ygg1 §11.5), and listed in spec §4 (User
account). Existing slots have none.

Revision ID: 0070
Revises: 0067
Create Date: 2026-11-21 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0070"
down_revision: str | None = "0067"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("key_slots", sa.Column("label", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("key_slots", "label")
