"""Annotation sessions' references checked at commit, so a project can be deleted.

Deleting a project cascades to its annotation sessions and, separately, to its annotations, whose
revisions and deletion records name those sessions. These references were checked at once
(`NO ACTION`, not deferrable): when the sessions' cascade ran first, the records still pointing
at them made the whole deletion fail (500 on `DELETE /v1/admin/projects/{id}`). Checked at commit
instead, they see the state once every cascade has run; deleting a session that is still named
stays refused, as before.

Revision ID: 0062
Revises: 0061
Create Date: 2026-11-10 10:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

revision: str = "0062"
down_revision: str | None = "0061"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (table, column): each references annotation_sessions.id with no ON DELETE rule.
REFERENCES = (
    ("annotation_deletions", "session_id"),
    ("annotation_revisions", "session_id"),
    ("annotation_revisions", "reverts_session_id"),
)


def _replace(*, deferred: bool) -> None:
    for table, column in REFERENCES:
        name = f"fk_{table}_{column}_annotation_sessions"
        op.drop_constraint(name, table, type_="foreignkey")
        op.create_foreign_key(
            name,
            table,
            "annotation_sessions",
            [column],
            ["id"],
            deferrable=True if deferred else None,
            initially="DEFERRED" if deferred else None,
        )


def upgrade() -> None:
    _replace(deferred=True)


def downgrade() -> None:
    _replace(deferred=False)
