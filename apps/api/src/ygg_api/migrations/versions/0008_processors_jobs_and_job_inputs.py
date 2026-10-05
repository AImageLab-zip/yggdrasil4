"""Processors, jobs and job inputs (WP-29)

Registered processors mirror their signed `processor` records and keep their bearer token
hashed; jobs list their targets, site, lease and sealed parameters; job inputs list every object
a job may read, with the key grant of per-job access.

Revision ID: 0008
Revises: 0007
Create Date: 2026-10-05 04:36:33.275256
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "processors",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("entry_id", sa.String(length=64), nullable=False),
        sa.Column("descriptor", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("descriptor_sha256", sa.LargeBinary(), nullable=False),
        sa.Column("x25519_public", sa.LargeBinary(), nullable=False),
        sa.Column("ed25519_public", sa.LargeBinary(), nullable=False),
        sa.Column(
            "access",
            sa.Enum("per-job", "full-project", name="processoraccess", native_enum=False),
            nullable=False,
        ),
        sa.Column(
            "status",
            sa.Enum("active", "revoked", name="processorstatus", native_enum=False),
            nullable=False,
        ),
        sa.Column("token_hash", sa.LargeBinary(), nullable=True),
        sa.Column("log_seq", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "access IN ('per-job', 'full-project')", name=op.f("ck_processors_access")
        ),
        sa.CheckConstraint(
            "status = 'active' OR token_hash IS NULL",
            name=op.f("ck_processors_revoked_without_token"),
        ),
        sa.CheckConstraint("status IN ('active', 'revoked')", name=op.f("ck_processors_status")),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_processors_created_by_users")
        ),
        sa.ForeignKeyConstraint(
            ["project_id", "log_seq"],
            ["signed_log.project_id", "signed_log.seq"],
            name="fk_processors_log_record",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_processors_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_processors")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_processors_token_hash")),
    )
    op.create_index(op.f("ix_processors_project_id"), "processors", ["project_id"], unique=False)
    op.create_table(
        "jobs",
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("processor_id", sa.Uuid(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("site_id", sa.Uuid(), nullable=False),
        sa.Column(
            "status",
            sa.Enum(
                "queued",
                "claimed",
                "running",
                "uploading",
                "succeeded",
                "failed",
                "expired",
                "cancelled",
                name="jobstatus",
                native_enum=False,
            ),
            nullable=False,
        ),
        sa.Column("targets", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("parameters", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("lease_id", sa.Uuid(), nullable=True),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expiries", sa.Integer(), nullable=False),
        sa.Column("error", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('queued', 'claimed', 'running', 'uploading', 'succeeded', 'failed', "
            "'expired', 'cancelled')",
            name=op.f("ck_jobs_status"),
        ),
        sa.CheckConstraint(
            "status NOT IN ('claimed', 'running', 'uploading') "
            "OR (lease_id IS NOT NULL AND lease_expires_at IS NOT NULL)",
            name=op.f("ck_jobs_leased"),
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_jobs_created_by_users")
        ),
        sa.ForeignKeyConstraint(
            ["processor_id"],
            ["processors.id"],
            name=op.f("fk_jobs_processor_id_processors"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id", "site_id"], ["sites.project_id", "sites.id"], name="fk_jobs_site"
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_jobs_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_jobs")),
    )
    op.create_index(
        "ix_jobs_processor_id_status_id", "jobs", ["processor_id", "status", "id"], unique=False
    )
    op.create_index("ix_jobs_project_id_id", "jobs", ["project_id", "id"], unique=False)
    op.create_table(
        "job_inputs",
        sa.Column("job_id", sa.Uuid(), nullable=False),
        sa.Column("object_id", sa.Uuid(), nullable=False),
        sa.Column(
            "kind",
            sa.Enum(
                "patient",
                "study",
                "series",
                "asset",
                "annotation",
                name="inputkind",
                native_enum=False,
            ),
            nullable=False,
        ),
        sa.Column("revision", sa.Integer(), nullable=True),
        sa.Column("epoch", sa.Integer(), nullable=True),
        sa.Column("grant", sa.LargeBinary(), nullable=True),
        sa.CheckConstraint(
            "kind IN ('patient', 'study', 'series', 'asset', 'annotation')",
            name=op.f("ck_job_inputs_kind"),
        ),
        sa.CheckConstraint(
            '(epoch IS NULL) = ("grant" IS NULL)', name=op.f("ck_job_inputs_grant_epoch")
        ),
        sa.ForeignKeyConstraint(
            ["job_id"], ["jobs.id"], name=op.f("fk_job_inputs_job_id_jobs"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("job_id", "object_id", name=op.f("pk_job_inputs")),
    )


def downgrade() -> None:
    op.drop_table("job_inputs")
    op.drop_index("ix_jobs_project_id_id", table_name="jobs")
    op.drop_index("ix_jobs_processor_id_status_id", table_name="jobs")
    op.drop_table("jobs")
    op.drop_index(op.f("ix_processors_project_id"), table_name="processors")
    op.drop_table("processors")
