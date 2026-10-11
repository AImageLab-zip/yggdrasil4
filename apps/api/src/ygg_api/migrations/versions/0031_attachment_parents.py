"""Attachments filed under studies and patients (WP-84)

An attachment (`ygg.attachment.file@1`) is a derived asset filed under its annotation's target.
A series-level target keeps the asset under its series as before; a study- or patient-level one
files it under that row (`study_id`, `patient_id`), so `series_id` becomes nullable. Exactly one
parent is set, and source assets always have a series.

Revision ID: 0031
Revises: 0030
Create Date: 2026-10-11 21:45:40.161608
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0031"
down_revision: str | None = "0030"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("assets", sa.Column("study_id", sa.Uuid(), nullable=True))
    op.add_column("assets", sa.Column("patient_id", sa.Uuid(), nullable=True))
    op.alter_column("assets", "series_id", existing_type=sa.UUID(), nullable=True)
    op.create_index(op.f("ix_assets_patient_id"), "assets", ["patient_id"], unique=False)
    op.create_index(op.f("ix_assets_study_id"), "assets", ["study_id"], unique=False)
    op.create_foreign_key(
        "fk_assets_patient",
        "assets",
        "patients",
        ["project_id", "site_id", "patient_id"],
        ["project_id", "site_id", "id"],
    )
    op.create_foreign_key(
        "fk_assets_study",
        "assets",
        "studies",
        ["project_id", "site_id", "study_id"],
        ["project_id", "site_id", "id"],
    )
    op.create_check_constraint(
        op.f("ck_assets_one_parent"),
        "assets",
        "num_nonnulls(series_id, study_id, patient_id) = 1",
    )
    op.create_check_constraint(
        op.f("ck_assets_source_in_series"), "assets", "role = 'derived' OR series_id IS NOT NULL"
    )


def downgrade() -> None:
    # Attachments of studies and patients have no series to go back to.
    op.execute("DELETE FROM assets WHERE series_id IS NULL")
    op.drop_constraint(op.f("ck_assets_source_in_series"), "assets", type_="check")
    op.drop_constraint(op.f("ck_assets_one_parent"), "assets", type_="check")
    op.drop_constraint("fk_assets_study", "assets", type_="foreignkey")
    op.drop_constraint("fk_assets_patient", "assets", type_="foreignkey")
    op.drop_index(op.f("ix_assets_study_id"), table_name="assets")
    op.drop_index(op.f("ix_assets_patient_id"), table_name="assets")
    op.alter_column("assets", "series_id", existing_type=sa.UUID(), nullable=False)
    op.drop_column("assets", "patient_id")
    op.drop_column("assets", "study_id")
