"""Project banners (spec §4): asset role `banner`, the project's like an example image, and
the project's current one.

Revision ID: 0053
Revises: 0052
Create Date: 2026-10-26 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0053"
down_revision: str | None = "0052"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(op.f("ck_assets_role"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_one_parent"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_source_in_series"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_example_no_site"), "assets", type_="check")
    op.create_check_constraint(
        op.f("ck_assets_role"),
        "assets",
        "role IN ('source', 'derived', 'thumbnail', 'example', 'banner')",
    )
    op.create_check_constraint(
        op.f("ck_assets_one_parent"),
        "assets",
        "num_nonnulls(series_id, study_id, patient_id) = (CASE WHEN role IN ('example',"
        " 'banner') THEN 0 ELSE 1 END)",
    )
    op.create_check_constraint(
        op.f("ck_assets_source_in_series"),
        "assets",
        "role IN ('derived', 'example', 'banner') OR series_id IS NOT NULL",
    )
    op.create_check_constraint(
        op.f("ck_assets_project_asset_no_site"),
        "assets",
        "(role IN ('example', 'banner')) = (site_id IS NULL)",
    )
    op.add_column("projects", sa.Column("banner_asset_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_projects_banner_asset_id_assets"),
        "projects",
        "assets",
        ["banner_asset_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("fk_projects_banner_asset_id_assets"), "projects", type_="foreignkey")
    op.drop_column("projects", "banner_asset_id")
    # Banners have no place in the older schema.
    op.execute("DELETE FROM assets WHERE role = 'banner'")
    op.drop_constraint(op.f("ck_assets_project_asset_no_site"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_source_in_series"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_one_parent"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_role"), "assets", type_="check")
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
