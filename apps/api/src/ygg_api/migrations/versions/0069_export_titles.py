"""Exports: the release title sealed for the project's admins

`exports.title` holds the title an admin gave a release as a `project-text` small object
(`EncryptedText`), so the Releases list can name each release. Ciphertext: the server never opens
it.

Revision ID: 0069
Revises: 0068
Create Date: 2026-11-21 13:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0069"
down_revision: str | None = "0068"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "exports",
        sa.Column("title", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("exports", "title")
