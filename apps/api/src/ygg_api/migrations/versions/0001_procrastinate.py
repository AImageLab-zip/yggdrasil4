"""Install the Procrastinate 3.10.0 job-queue schema.

Revision ID: 0001
Revises:
Create Date: 2026-10-03
"""

import re
from collections.abc import Sequence
from pathlib import Path

from alembic import op

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SCHEMA = Path(__file__).parent.parent / "sql" / "procrastinate-3.10.0.sql"


def _execute_script(sql: str) -> None:
    # Bypass bind-parameter parsing: the script contains `%` and `:` and several statements.
    op.get_bind().exec_driver_sql(sql, execution_options={"no_parameters": True})


def upgrade() -> None:
    _execute_script(SCHEMA.read_text(encoding="utf-8"))


def downgrade() -> None:
    created = re.findall(r"^CREATE (TABLE|FUNCTION|TYPE) (\w+)", SCHEMA.read_text(), re.M)
    # Tables first (their indexes and triggers go with them), then functions, then types.
    for kind in ("TABLE", "FUNCTION", "TYPE"):
        for created_kind, name in created:
            if created_kind == kind:
                _execute_script(f"DROP {kind} IF EXISTS {name} CASCADE")
