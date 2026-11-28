"""Data passwords (YGG1 1.13, owner decision of 28 November 2026): key bundles get a `password`
slot kind, so a new device unlocks with the email code and the person's data password, without
another device's approval. The server stores the slot like any other and never sees the password.

Revision ID: 0077
Revises: 0076
Create Date: 2026-11-28 15:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

revision: str = "0077"
down_revision: str | None = "0076"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(op.f("ck_key_slots_kind"), "key_slots", type_="check")
    op.create_check_constraint(
        op.f("ck_key_slots_kind"), "key_slots", "kind IN ('passkey-prf', 'device', 'password')"
    )


def downgrade() -> None:
    # A bundle that loses its password slot may be left with none: dropping it is the operator's
    # call (`ygg-admin restore-keys`), so the downgrade refuses while any exists.
    op.execute(
        """
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM key_slots WHERE kind = 'password') THEN
            RAISE EXCEPTION 'password slots exist: downgrading would lock their owners out';
          END IF;
        END $$
        """
    )
    op.drop_constraint(op.f("ck_key_slots_kind"), "key_slots", type_="check")
    op.create_check_constraint(
        op.f("ck_key_slots_kind"), "key_slots", "kind IN ('passkey-prf', 'device')"
    )
