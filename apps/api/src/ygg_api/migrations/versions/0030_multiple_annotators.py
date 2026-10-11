"""Multiple annotators per item (WP-81): consensus annotations and task assignments

A consensus (`annotations.consensus`, its rule) is derived by a reviewer from several readers'
annotations and counts as no reader: the user reader index leaves it out, and a task and target
have at most one live consensus (geometry types excepted). `task_assignments` lists the members
an admin assigned to a task whose manifest entry says `assignment: "assigned"`.

Revision ID: 0030
Revises: 0029
Create Date: 2026-10-11 15:49:38.668557
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0030"
down_revision: str | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SINGLE = "type NOT LIKE 'ygg.geometry.%'"
RULES = "'majority-vote', 'median', 'mean', 'staple', 'adjudicator'"


def _user_reader(consensus: bool) -> None:
    op.drop_index("uq_annotations_user_reader", table_name="annotations")
    where = "deleted_at IS NULL AND author_user_id IS NOT NULL"
    if consensus:
        where += " AND consensus IS NULL"
    op.create_index(
        "uq_annotations_user_reader",
        "annotations",
        ["task_id", "target_id", "author_user_id"],
        unique=True,
        postgresql_where=sa.text(f"{where} AND {SINGLE}"),
    )


def upgrade() -> None:
    op.create_table(
        "task_assignments",
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("task_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_task_assignments_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_task_assignments_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "project_id", "task_id", "user_id", name=op.f("pk_task_assignments")
        ),
    )
    op.add_column("annotations", sa.Column("consensus", sa.String(length=32), nullable=True))
    op.create_check_constraint(
        op.f("ck_annotations_consensus"), "annotations", f"consensus IN ({RULES})"
    )
    op.create_check_constraint(
        op.f("ck_annotations_consensus_by_member"),
        "annotations",
        "consensus IS NULL OR author_user_id IS NOT NULL",
    )
    _user_reader(consensus=True)
    op.create_index(
        "uq_annotations_consensus",
        "annotations",
        ["task_id", "target_id"],
        unique=True,
        postgresql_where=sa.text(f"deleted_at IS NULL AND consensus IS NOT NULL AND {SINGLE}"),
    )


def downgrade() -> None:
    op.drop_index("uq_annotations_consensus", table_name="annotations")
    # Fails while a reviewer holds a live consensus besides their own reading of a target.
    _user_reader(consensus=False)
    op.drop_constraint(op.f("ck_annotations_consensus_by_member"), "annotations", type_="check")
    op.drop_constraint(op.f("ck_annotations_consensus"), "annotations", type_="check")
    op.drop_column("annotations", "consensus")
    op.drop_table("task_assignments")
