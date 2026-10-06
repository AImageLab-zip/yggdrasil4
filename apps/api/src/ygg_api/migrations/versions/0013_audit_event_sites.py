"""The site of audit events about a site's objects (WP-40)

`audit_events.site_id` holds the site of the patient, study, series, asset, annotation or job
an event is about, so a member limited to one site lists only that site's events and the
project-wide ones (review finding M10). It is not part of the event hash. Existing events take
the site of their object where the row still exists; events about rows that retention already
deleted keep none, and site-scoped members do not see them.

Revision ID: 0013
Revises: 0012
Create Date: 2026-10-06 12:10:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OBJECTS = {
    "patient": "patients",
    "study": "studies",
    "series": "series",
    "asset": "assets",
    "annotation": "annotations",
    "job": "jobs",
}
"""Action prefix → the table of the objects such events are about."""


def upgrade() -> None:
    op.add_column("audit_events", sa.Column("site_id", sa.Uuid(), nullable=True))
    for kind, table in OBJECTS.items():
        op.execute(
            f"""
            UPDATE audit_events SET site_id = objects.site_id
            FROM {table} AS objects
            WHERE audit_events.project_id = objects.project_id
              AND audit_events.object_id = objects.id
              AND audit_events.action LIKE '{kind}.%'
            """  # noqa: S608 (constants above)
        )


def downgrade() -> None:
    op.drop_column("audit_events", "site_id")
