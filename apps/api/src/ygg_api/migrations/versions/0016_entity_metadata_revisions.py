"""Entity metadata revisions (WP-47)

YGG1 1.1 binds a row's `enc_meta` to a per-row revision (specs/ygg1 §4.1): 0 when the row is
created, +1 on every rewrite. The server stores it in plaintext (spec §4) and requires each write
to carry the next value. Existing rows start at 0; their `enc_meta` is still version 1, which
clients no longer open: development data is seeded again (`make seed`).

Revision ID: 0016
Revises: 0015
Create Date: 2026-10-07 00:55:17.405028
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = ("patients", "studies", "series", "assets")


def upgrade() -> None:
    for table in TABLES:
        op.add_column(
            table, sa.Column("meta_revision", sa.BigInteger(), server_default="0", nullable=False)
        )
        op.create_check_constraint(
            op.f(f"ck_{table}_meta_revision"), table, "meta_revision BETWEEN 0 AND 4294967295"
        )


def downgrade() -> None:
    for table in reversed(TABLES):
        op.drop_constraint(op.f(f"ck_{table}_meta_revision"), table, type_="check")
        op.drop_column(table, "meta_revision")
