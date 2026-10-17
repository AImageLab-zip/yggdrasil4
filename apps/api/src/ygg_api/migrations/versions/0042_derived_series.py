"""Derived series: series a processor writes next to their source, and on-upload jobs kept once
per processor and target (architecture §39).

Revision ID: 0042
Revises: 0041
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0042"
down_revision: str | None = "0041"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("series", sa.Column("derived_from_series_id", sa.Uuid(), nullable=True))
    op.add_column("series", sa.Column("job_id", sa.Uuid(), nullable=True))
    op.add_column("series", sa.Column("creator_processor_id", sa.Uuid(), nullable=True))
    op.add_column(
        "series", sa.Column("pending", sa.Boolean(), server_default=sa.false(), nullable=False)
    )
    op.add_column("series", sa.Column("signature", sa.LargeBinary(), nullable=True))
    op.add_column("series", sa.Column("statement_hash", sa.LargeBinary(), nullable=True))
    op.add_column("series", sa.Column("chained_at", sa.DateTime(timezone=True), nullable=True))
    op.create_foreign_key(
        op.f("fk_series_creator_processor_id_processors"),
        "series",
        "processors",
        ["creator_processor_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_index(op.f("ix_series_derived_from_series_id"), "series", ["derived_from_series_id"])
    op.create_index(
        "ix_series_pending",
        "series",
        ["created_at"],
        postgresql_where=sa.text("pending AND deleted_at IS NULL"),
    )
    op.create_check_constraint(
        op.f("ck_series_derived"),
        "series",
        "(derived_from_series_id IS NULL) = (job_id IS NULL)"
        " AND (derived_from_series_id IS NULL) = (creator_processor_id IS NULL)"
        " AND (derived_from_series_id IS NOT NULL OR NOT pending)",
    )
    op.add_column("assets", sa.Column("meta_signature", sa.LargeBinary(), nullable=True))
    op.add_column(
        "jobs",
        sa.Column("trigger", sa.String(length=9), server_default="manual", nullable=False),
    )
    op.add_column("jobs", sa.Column("trigger_target_id", sa.Uuid(), nullable=True))
    op.create_check_constraint(
        op.f("ck_jobs_trigger"), "jobs", "trigger IN ('manual', 'on-upload')"
    )
    op.create_check_constraint(
        op.f("ck_jobs_trigger_target"),
        "jobs",
        "(trigger = 'on-upload') = (trigger_target_id IS NOT NULL)",
    )
    op.create_index(
        "uq_jobs_on_upload",
        "jobs",
        ["processor_id", "trigger_target_id"],
        unique=True,
        postgresql_where=sa.text("trigger = 'on-upload'"),
    )
    op.drop_constraint(op.f("ck_job_outputs_kind"), "job_outputs", type_="check")
    op.create_check_constraint(
        op.f("ck_job_outputs_kind"), "job_outputs", "kind IN ('asset', 'annotation', 'series')"
    )


def downgrade() -> None:
    op.execute("DELETE FROM job_outputs WHERE kind = 'series'")
    op.drop_constraint(op.f("ck_job_outputs_kind"), "job_outputs", type_="check")
    op.create_check_constraint(
        op.f("ck_job_outputs_kind"), "job_outputs", "kind IN ('asset', 'annotation')"
    )
    op.drop_index("uq_jobs_on_upload", table_name="jobs")
    op.drop_constraint(op.f("ck_jobs_trigger_target"), "jobs", type_="check")
    op.drop_constraint(op.f("ck_jobs_trigger"), "jobs", type_="check")
    op.drop_column("jobs", "trigger_target_id")
    op.drop_column("jobs", "trigger")
    op.drop_column("assets", "meta_signature")
    # Derived series have no place in the older schema.
    op.execute(
        "DELETE FROM assets WHERE series_id IN"
        " (SELECT id FROM series WHERE derived_from_series_id IS NOT NULL)"
    )
    op.execute("DELETE FROM series WHERE derived_from_series_id IS NOT NULL")
    op.drop_constraint(op.f("ck_series_derived"), "series", type_="check")
    op.drop_index("ix_series_pending", table_name="series")
    op.drop_index(op.f("ix_series_derived_from_series_id"), table_name="series")
    op.drop_constraint(
        op.f("fk_series_creator_processor_id_processors"), "series", type_="foreignkey"
    )
    op.drop_column("series", "chained_at")
    op.drop_column("series", "statement_hash")
    op.drop_column("series", "signature")
    op.drop_column("series", "pending")
    op.drop_column("series", "creator_processor_id")
    op.drop_column("series", "job_id")
    op.drop_column("series", "derived_from_series_id")
