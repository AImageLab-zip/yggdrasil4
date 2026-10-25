"""Process log batches (spec §12): each annotation session's encrypted log, in batches, and
export inputs of kind `annotation-log`.

Revision ID: 0047
Revises: 0046
Create Date: 2026-10-25 23:10:45.028699
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0047"
down_revision: str | None = "0046"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "annotation_log_batches",
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("session_id", sa.Uuid(), nullable=False),
        sa.Column("seq", sa.BigInteger(), nullable=False),
        sa.Column("epoch", sa.Integer(), nullable=False),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.CheckConstraint("epoch >= 1", name=op.f("ck_annotation_log_batches_epoch")),
        sa.CheckConstraint(
            "seq BETWEEN 0 AND 4294967295", name=op.f("ck_annotation_log_batches_seq")
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_annotation_log_batches_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["session_id"],
            ["annotation_sessions.id"],
            name=op.f("fk_annotation_log_batches_session_id_annotation_sessions"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_annotation_log_batches")),
        sa.UniqueConstraint("session_id", "seq", name=op.f("uq_annotation_log_batches_session_id")),
    )
    op.create_index(
        "ix_annotation_log_batches_project_id_id",
        "annotation_log_batches",
        ["project_id", "id"],
        unique=False,
    )
    op.alter_column("export_inputs", "kind", type_=sa.String(14), existing_nullable=False)
    _kinds("'patient', 'study', 'series', 'asset', 'annotation', 'annotation-log'")


def _kinds(values: str) -> None:
    op.drop_constraint(op.f("ck_export_inputs_kind"), "export_inputs", type_="check")
    op.create_check_constraint(
        op.f("ck_export_inputs_kind"), "export_inputs", f"kind IN ({values})"
    )


def downgrade() -> None:
    op.execute("DELETE FROM export_inputs WHERE kind = 'annotation-log'")
    _kinds("'patient', 'study', 'series', 'asset', 'annotation'")
    op.alter_column("export_inputs", "kind", type_=sa.String(10), existing_nullable=False)
    op.drop_index("ix_annotation_log_batches_project_id_id", table_name="annotation_log_batches")
    op.drop_table("annotation_log_batches")
