"""The installation's processor catalog (WP-79, spec §10): descriptors a superadmin offers to
every project, with an optional image by digest and a note; withdrawn entries are kept.

Revision ID: 0028
Revises: 0027
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0028"
down_revision: str | None = "0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "processor_catalog",
        sa.Column("descriptor", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("descriptor_bytes", sa.LargeBinary(), nullable=False),
        sa.Column("descriptor_sha256", sa.LargeBinary(), nullable=False),
        sa.Column("image", sa.String(length=500), nullable=True),
        sa.Column("note", sa.String(length=2000), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column("withdrawn_at", sa.DateTime(timezone=True), nullable=True),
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
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_processor_catalog_created_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_processor_catalog")),
    )
    op.create_index(
        "uq_processor_catalog_offered_sha256",
        "processor_catalog",
        ["descriptor_sha256"],
        unique=True,
        postgresql_where="withdrawn_at IS NULL",
    )


def downgrade() -> None:
    op.drop_index(
        "uq_processor_catalog_offered_sha256",
        table_name="processor_catalog",
        postgresql_where="withdrawn_at IS NULL",
    )
    op.drop_table("processor_catalog")
