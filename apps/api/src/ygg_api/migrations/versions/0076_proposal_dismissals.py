"""Processor proposals members dismissed.

A member who disagrees with a processor's proposal dismisses it (spec §6): it leaves their task
panel on every device, and the processor's statistics count the readers who dismissed each
proposal. One row per member and proposal: plaintext metadata listed in spec §4.

Revision ID: 0076
Revises: 0075
Create Date: 2026-11-21 18:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0076"
down_revision: str | None = "0075"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "proposal_dismissals",
        sa.Column("annotation_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["annotation_id"],
            ["annotations.id"],
            name=op.f("fk_proposal_dismissals_annotation_id_annotations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_proposal_dismissals_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_proposal_dismissals_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("annotation_id", "user_id", name=op.f("pk_proposal_dismissals")),
    )
    op.create_index(
        "ix_proposal_dismissals_project_id_user_id",
        "proposal_dismissals",
        ["project_id", "user_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_proposal_dismissals_project_id_user_id", table_name="proposal_dismissals")
    op.drop_table("proposal_dismissals")
