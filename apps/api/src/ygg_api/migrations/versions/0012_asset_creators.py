"""Asset creators and the pending-upload index (WP-39)

`assets.creator_user_id` and `assets.creator_processor_id` record who reserved an asset: only
they get its upload URLs (review finding L5). Existing processor outputs take their job's
processor; complete member assets take the actor of their `asset.upload` audit event. Pending
member assets reserved before this revision keep no creator, so nobody re-issues their URLs and
the abandoned-upload sweep removes them. A partial index lists live pending assets for that
sweep.

Revision ID: 0012
Revises: 0011
Create Date: 2026-10-06 11:44:04.548967
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("assets", sa.Column("creator_user_id", sa.Uuid(), nullable=True))
    op.add_column("assets", sa.Column("creator_processor_id", sa.Uuid(), nullable=True))
    op.create_index(
        "ix_assets_pending",
        "assets",
        ["updated_at"],
        unique=False,
        postgresql_where="state = 'pending' AND deleted_at IS NULL",
    )
    op.create_foreign_key(
        op.f("fk_assets_creator_user_id_users"), "assets", "users", ["creator_user_id"], ["id"]
    )
    op.create_foreign_key(
        op.f("fk_assets_creator_processor_id_processors"),
        "assets",
        "processors",
        ["creator_processor_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_check_constraint(
        op.f("ck_assets_one_creator"),
        "assets",
        "creator_user_id IS NULL OR creator_processor_id IS NULL",
    )
    op.execute(
        """
        UPDATE assets SET creator_processor_id = jobs.processor_id
        FROM job_outputs JOIN jobs ON jobs.id = job_outputs.job_id
        WHERE job_outputs.kind = 'asset' AND job_outputs.object_id = assets.id
        """
    )
    op.execute(
        """
        UPDATE assets SET creator_user_id = uploads.actor_id
        FROM (
            SELECT DISTINCT ON (object_id) object_id, project_id, actor_id
            FROM audit_events
            WHERE action = 'asset.upload' AND actor_id IN (SELECT id FROM users)
            ORDER BY object_id, seq
        ) AS uploads
        WHERE uploads.object_id = assets.id
          AND uploads.project_id = assets.project_id
          AND assets.creator_processor_id IS NULL
        """
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_assets_one_creator"), "assets", type_="check")
    op.drop_constraint(
        op.f("fk_assets_creator_processor_id_processors"), "assets", type_="foreignkey"
    )
    op.drop_constraint(op.f("fk_assets_creator_user_id_users"), "assets", type_="foreignkey")
    op.drop_index(
        "ix_assets_pending",
        table_name="assets",
        postgresql_where="state = 'pending' AND deleted_at IS NULL",
    )
    op.drop_column("assets", "creator_processor_id")
    op.drop_column("assets", "creator_user_id")
