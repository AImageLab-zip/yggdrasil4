"""OTP failure guards, network tags and the address check (WP-44)

`otp_guards` counts failed code checks per address (keyed by HMAC) and UTC day, and holds the
delay past the daily budget (review finding M9). `otp_challenges.network_tag` is an HMAC of the
requesting client's network, so a new request replaces only that network's codes (L2).

Addresses must now be plain `local@domain` (L13). Stored ones are not changed; the upgrade
checks `users.email` and `project_requests.email` against the grammar as it stood in WP-44 (a
copy, so later changes to the code do not change this migration) and logs the IDs of rows that
fail, for the operator to review.

Revision ID: 0015
Revises: 0014
Create Date: 2026-10-06 20:50:13.690434
"""

import logging
import re
from collections.abc import Sequence
from email.utils import parseaddr

import sqlalchemy as sa
from alembic import op

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")

_ATEXT = r"[a-z0-9!#$%&'*+/=?^_`{|}~-]"
_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_EMAIL = re.compile(rf"(?P<local>{_ATEXT}+(?:\.{_ATEXT}+)*)@(?P<domain>{_LABEL}(?:\.{_LABEL})+)")


def _plain(email: str) -> bool:
    match = _EMAIL.fullmatch(email)
    return (
        match is not None
        and len(email) <= 254
        and len(match["local"]) <= 64
        and not match["domain"].rsplit(".", 1)[1].isdigit()
        and parseaddr(email, strict=True) == ("", email)
    )


def check_addresses(connection: sa.Connection) -> dict[str, list[str]]:
    """IDs of the rows whose address the WP-44 grammar refuses, per table."""
    failing: dict[str, list[str]] = {}
    for table in ("users", "project_requests"):
        rows = connection.execute(sa.text(f"SELECT id, email FROM {table} ORDER BY id"))  # noqa: S608
        ids = [str(row_id) for row_id, email in rows if not _plain(email)]
        if ids:
            failing[table] = ids
    return failing


def upgrade() -> None:
    op.create_table(
        "otp_guards",
        sa.Column("subject", sa.LargeBinary(), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("failures", sa.Integer(), nullable=False),
        sa.Column("next_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("subject", name=op.f("pk_otp_guards")),
    )
    op.add_column("otp_challenges", sa.Column("network_tag", sa.LargeBinary(), nullable=True))
    if op.get_context().as_sql:
        return
    for table, ids in check_addresses(op.get_bind()).items():
        logger.warning(
            "Stored addresses that are not plain local@domain (WP-44): sign-in and invitations "
            "refuse them now; review these rows",
            extra={"table": table, "ids": ids},
        )


def downgrade() -> None:
    op.drop_column("otp_challenges", "network_tag")
    op.drop_table("otp_guards")
