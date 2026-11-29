"""Pipelines (YGG1 1.14, contracts 1.63.0, owner decision of 29 November 2026): a project's
processors move from its manifest to a pipeline document, signed apart with `pipeline` log
records; catalog entries may be offered to one project only; and in an open project the server
starts automatic jobs itself, so a job's creator may be nobody (the server, signing with the
escrow signer).

Revision ID: 0079
Revises: 0078
Create Date: 2026-11-29 14:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0079"
down_revision: str | None = "0078"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("projects", sa.Column("pipeline_version", sa.Integer(), nullable=True))
    op.create_table(
        "pipeline_versions",
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("document", sa.LargeBinary(), nullable=False),
        sa.Column("sha256", sa.LargeBinary(), nullable=False),
        sa.Column("log_seq", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id", "log_seq"],
            ["signed_log.project_id", "signed_log.seq"],
            name="fk_pipeline_versions_log_record",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_pipeline_versions_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("project_id", "version", name=op.f("pk_pipeline_versions")),
    )
    op.add_column("processor_catalog", sa.Column("project_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_processor_catalog_project_id_projects"),
        "processor_catalog",
        "projects",
        ["project_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.drop_index("uq_processor_catalog_offered_sha256", table_name="processor_catalog")
    op.create_index(
        "uq_processor_catalog_offered_sha256",
        "processor_catalog",
        ["descriptor_sha256", "project_id"],
        unique=True,
        postgresql_where=sa.text("withdrawn_at IS NULL"),
        postgresql_nulls_not_distinct=True,
    )
    op.alter_column("jobs", "created_by", existing_type=sa.Uuid(), nullable=True)


def downgrade() -> None:
    op.execute("DELETE FROM jobs WHERE created_by IS NULL")
    op.alter_column("jobs", "created_by", existing_type=sa.Uuid(), nullable=False)
    op.execute("DELETE FROM processor_catalog WHERE project_id IS NOT NULL")
    op.drop_index("uq_processor_catalog_offered_sha256", table_name="processor_catalog")
    op.create_index(
        "uq_processor_catalog_offered_sha256",
        "processor_catalog",
        ["descriptor_sha256"],
        unique=True,
        postgresql_where=sa.text("withdrawn_at IS NULL"),
    )
    op.drop_constraint(
        op.f("fk_processor_catalog_project_id_projects"), "processor_catalog", type_="foreignkey"
    )
    op.drop_column("processor_catalog", "project_id")
    op.drop_table("pipeline_versions")
    op.drop_column("projects", "pipeline_version")
