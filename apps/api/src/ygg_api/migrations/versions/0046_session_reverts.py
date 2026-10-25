"""Revisions that revert a deleted annotation session (spec §12): `reverts_session_id`.

Revision ID: 0046
Revises: 0045
Create Date: 2026-10-25 20:10:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0046"
down_revision: str | None = "0045"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("annotation_revisions", sa.Column("reverts_session_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_annotation_revisions_reverts_session_id_annotation_sessions"),
        "annotation_revisions",
        "annotation_sessions",
        ["reverts_session_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("fk_annotation_revisions_reverts_session_id_annotation_sessions"),
        "annotation_revisions",
        type_="foreignkey",
    )
    op.drop_column("annotation_revisions", "reverts_session_id")
