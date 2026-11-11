"""A processor's proposals per run, and which run annotators are offered.

A processor had one live annotation of a task on a target (and frame): a job's result replaced
the one before, whatever its parameters. A processor that is run with several sets of parameters
(an agent with several models) now keeps a proposal of each run. The server cannot compare
parameters (they are sealed, and a result's `parametersHash` is keyed per job), so the
triggering client gives each job a run tag, the same for the processor's jobs with the same
parameters (`jobs.run_tag`, contracts 1.54.0). A result carries its job's tag
(`annotations.run`, empty for a job without one and for members' annotations), and the unique
index of processors' annotations includes it. Every result written before this migration has
the empty run.

`proposal_offers` holds, per project and processor entry, the run whose proposals annotators
are offered, when an admin chose one; without a row it is the run of the processor's first
result in the project.

Revision ID: 0063
Revises: 0062
Create Date: 2026-11-11 18:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0063"
down_revision: str | None = "0062"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

INDEX = "uq_annotations_processor_reader"
WHERE = "deleted_at IS NULL AND author_processor IS NOT NULL AND type NOT LIKE 'ygg.geometry.%'"


def upgrade() -> None:
    op.add_column("jobs", sa.Column("run_tag", sa.LargeBinary(), nullable=True))
    op.add_column(
        "annotations",
        sa.Column("run", sa.LargeBinary(), server_default=sa.text("''::bytea"), nullable=False),
    )
    op.drop_index(INDEX, table_name="annotations")
    op.create_index(
        INDEX,
        "annotations",
        ["task_id", "target_id", "author_processor", "frame", "run"],
        unique=True,
        postgresql_where=sa.text(WHERE),
        postgresql_nulls_not_distinct=True,
    )
    op.create_table(
        "proposal_offers",
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("entry_id", sa.String(length=64), nullable=False),
        sa.Column("run", sa.LargeBinary(), nullable=False),
        sa.Column("set_by", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_proposal_offers_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["set_by"], ["users.id"], name=op.f("fk_proposal_offers_set_by_users")
        ),
        sa.PrimaryKeyConstraint("project_id", "entry_id", name=op.f("pk_proposal_offers")),
    )


def downgrade() -> None:
    op.drop_table("proposal_offers")
    # One live annotation per processor again: of several runs on a target, the newest stays
    # and the others are tombstoned, as a re-run did.
    op.execute(
        """
        UPDATE annotations AS a
        SET deleted_at = now()
        WHERE a.deleted_at IS NULL
          AND a.author_processor IS NOT NULL
          AND a.type NOT LIKE 'ygg.geometry.%'
          AND EXISTS (
            SELECT 1 FROM annotations AS newer
            WHERE newer.deleted_at IS NULL
              AND newer.author_processor = a.author_processor
              AND newer.task_id = a.task_id
              AND newer.target_id = a.target_id
              AND newer.frame IS NOT DISTINCT FROM a.frame
              AND newer.type NOT LIKE 'ygg.geometry.%'
              AND (newer.created_at, newer.id) > (a.created_at, a.id)
          )
        """
    )
    op.drop_index(INDEX, table_name="annotations")
    op.create_index(
        INDEX,
        "annotations",
        ["task_id", "target_id", "author_processor", "frame"],
        unique=True,
        postgresql_where=sa.text(WHERE),
        postgresql_nulls_not_distinct=True,
    )
    op.drop_column("annotations", "run")
    op.drop_column("jobs", "run_tag")
