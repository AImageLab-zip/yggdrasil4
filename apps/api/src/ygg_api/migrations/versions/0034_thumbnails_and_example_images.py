"""Thumbnails and example images (WP-94)

Two asset roles: `thumbnail`, a series' small picture made at ingest, and `example`, an example
image of a label guideline, which belongs to the project: no parent row and no site, so
`site_id` becomes nullable for it alone.

Revision ID: 0034
Revises: 0033
Create Date: 2026-10-13 16:24:44.332827
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0034"
down_revision: str | None = "0033"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(op.f("ck_assets_role"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_one_parent"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_source_in_series"), "assets", type_="check")
    op.alter_column(
        "assets",
        "role",
        existing_type=sa.VARCHAR(length=7),
        type_=sa.VARCHAR(length=9),
        existing_nullable=False,
        existing_server_default=sa.text("'source'::character varying"),
    )
    op.alter_column("assets", "site_id", existing_type=sa.UUID(), nullable=True)
    op.create_check_constraint(
        op.f("ck_assets_role"), "assets", "role IN ('source', 'derived', 'thumbnail', 'example')"
    )
    op.create_check_constraint(
        op.f("ck_assets_one_parent"),
        "assets",
        "num_nonnulls(series_id, study_id, patient_id) = (CASE role WHEN 'example' THEN 0"
        " ELSE 1 END)",
    )
    op.create_check_constraint(
        op.f("ck_assets_source_in_series"),
        "assets",
        "role IN ('derived', 'example') OR series_id IS NOT NULL",
    )
    op.create_check_constraint(
        op.f("ck_assets_example_no_site"), "assets", "(role = 'example') = (site_id IS NULL)"
    )


def downgrade() -> None:
    # Thumbnails and example images have no place in the older schema.
    op.execute("DELETE FROM assets WHERE role IN ('thumbnail', 'example')")
    op.drop_constraint(op.f("ck_assets_example_no_site"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_source_in_series"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_one_parent"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_role"), "assets", type_="check")
    op.alter_column("assets", "site_id", existing_type=sa.UUID(), nullable=False)
    op.alter_column(
        "assets",
        "role",
        existing_type=sa.VARCHAR(length=9),
        type_=sa.VARCHAR(length=7),
        existing_nullable=False,
        existing_server_default=sa.text("'source'::character varying"),
    )
    op.create_check_constraint(op.f("ck_assets_role"), "assets", "role IN ('source', 'derived')")
    op.create_check_constraint(
        op.f("ck_assets_one_parent"), "assets", "num_nonnulls(series_id, study_id, patient_id) = 1"
    )
    op.create_check_constraint(
        op.f("ck_assets_source_in_series"), "assets", "role = 'derived' OR series_id IS NOT NULL"
    )
