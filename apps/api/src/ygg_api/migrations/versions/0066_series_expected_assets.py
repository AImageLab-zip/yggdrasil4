"""Series: the source assets their upload expects

`series.expected_assets` is the number of source assets the uploader's client found for the
series. While fewer are complete, the series is an incomplete upload: marked in the workspace and
left out of the reader's queue. Null for series that state none. Plaintext metadata (spec §4,
Series row).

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
    op.add_column("series", sa.Column("expected_assets", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("series", "expected_assets")
