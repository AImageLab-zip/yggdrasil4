"""Annotation signatures (WP-100)

A member's annotation revision carries the member who wrote it (`signed_by`) and their Ed25519
signature over it (`member_signature`, YGG1 1.7 §6.5), both plaintext (spec §4). Revisions
written before stay unsigned; readers show them as not verified.

Revision ID: 0037
Revises: 0036
Create Date: 2026-10-14 05:17:00.562705
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0037"
down_revision: str | None = "0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("annotation_revisions", sa.Column("signed_by", sa.Uuid(), nullable=True))
    op.add_column(
        "annotation_revisions", sa.Column("member_signature", sa.LargeBinary(), nullable=True)
    )
    op.create_foreign_key(
        op.f("fk_annotation_revisions_signed_by_users"),
        "annotation_revisions",
        "users",
        ["signed_by"],
        ["id"],
    )
    op.create_check_constraint(
        op.f("ck_annotation_revisions_member_signature"),
        "annotation_revisions",
        "(signed_by IS NULL) = (member_signature IS NULL)",
    )
    op.create_check_constraint(
        op.f("ck_annotation_revisions_signed_by_member"),
        "annotation_revisions",
        "signed_by IS NULL OR key_mode = 'derived'",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("ck_annotation_revisions_signed_by_member"), "annotation_revisions", type_="check"
    )
    op.drop_constraint(
        op.f("ck_annotation_revisions_member_signature"), "annotation_revisions", type_="check"
    )
    op.drop_constraint(
        op.f("fk_annotation_revisions_signed_by_users"), "annotation_revisions", type_="foreignkey"
    )
    op.drop_column("annotation_revisions", "member_signature")
    op.drop_column("annotation_revisions", "signed_by")
