"""Protected export links (owner decision on WP-54f)

`exports.link_code_hash`: the SHA-256 of a protected link's code, salted with the export ID
(plaintext metadata, spec §4); null for a link that works without a code.

Revision ID: 0023
Revises: 0022
Create Date: 2026-10-08 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("exports", sa.Column("link_code_hash", sa.LargeBinary(), nullable=True))


def downgrade() -> None:
    op.drop_column("exports", "link_code_hash")
