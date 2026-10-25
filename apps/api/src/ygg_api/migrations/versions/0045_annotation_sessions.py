"""Annotation sessions (spec §6, §12): one span of a member's annotation mode.

Revisions written in one name it; when it ends, the derived assets only its intermediate
revisions referenced are deleted.

Revision ID: 0045
Revises: 0044
Create Date: 2026-10-25 17:25:37.495770
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0045"
down_revision: str | None = "0044"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "annotation_sessions",
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("active_seconds", sa.Integer(), nullable=False),
        sa.Column("items", sa.Integer(), nullable=False),
        sa.Column("discarded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.CheckConstraint(
            "active_seconds >= 0", name=op.f("ck_annotation_sessions_active_seconds")
        ),
        sa.CheckConstraint(
            "discarded_at IS NULL OR ended_at IS NOT NULL",
            name=op.f("ck_annotation_sessions_discarded"),
        ),
        sa.CheckConstraint(
            "ended_at IS NULL OR ended_at >= started_at", name=op.f("ck_annotation_sessions_ended")
        ),
        sa.CheckConstraint("items >= 0", name=op.f("ck_annotation_sessions_items")),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_annotation_sessions_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_annotation_sessions_user_id_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_annotation_sessions")),
    )
    op.create_index(
        "ix_annotation_sessions_open",
        "annotation_sessions",
        ["last_seen_at"],
        unique=False,
        postgresql_where="ended_at IS NULL",
    )
    op.create_index(
        "ix_annotation_sessions_project_id_user_id",
        "annotation_sessions",
        ["project_id", "user_id", "started_at"],
        unique=False,
    )
    op.add_column("annotation_revisions", sa.Column("session_id", sa.Uuid(), nullable=True))
    op.create_index(
        op.f("ix_annotation_revisions_session_id"),
        "annotation_revisions",
        ["session_id"],
        unique=False,
    )
    op.create_foreign_key(
        op.f("fk_annotation_revisions_session_id_annotation_sessions"),
        "annotation_revisions",
        "annotation_sessions",
        ["session_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("fk_annotation_revisions_session_id_annotation_sessions"),
        "annotation_revisions",
        type_="foreignkey",
    )
    op.drop_index(op.f("ix_annotation_revisions_session_id"), table_name="annotation_revisions")
    op.drop_column("annotation_revisions", "session_id")
    op.drop_index("ix_annotation_sessions_project_id_user_id", table_name="annotation_sessions")
    op.drop_index(
        "ix_annotation_sessions_open",
        table_name="annotation_sessions",
        postgresql_where="ended_at IS NULL",
    )
    op.drop_table("annotation_sessions")
