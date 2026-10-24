import importlib
import uuid

from alembic import command
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, delete, insert
from sqlalchemy.engine import make_url

from ygg_api import migrations
from ygg_api.auth.models import User
from ygg_api.settings import Settings


def test_history_has_exactly_one_head() -> None:
    script = ScriptDirectory.from_config(migrations.config())
    assert len(script.get_heads()) == 1


def test_models_match_the_migrated_schema(settings: Settings) -> None:
    # `settings` points at a database that `alembic upgrade head` built from nothing.
    command.check(migrations.config(settings.database_url))


def test_0015_reports_stored_addresses_the_grammar_refuses(settings: Settings) -> None:
    """Review finding L13: the upgrade lists rows whose address is not plain local@domain."""
    module = importlib.import_module(
        "ygg_api.migrations.versions.0015_otp_guards_and_address_check"
    )
    engine = create_engine(make_url(settings.database_url).set(drivername="postgresql+psycopg"))
    good, bad = uuid.uuid7(), uuid.uuid7()
    try:
        with engine.begin() as connection:
            for user_id, email in ((good, "ok@example.org"), (bad, '"x"<a@evil.co>')):
                connection.execute(insert(User).values(id=user_id, email=email))
            assert module.check_addresses(connection) == {"users": [str(bad)]}
            connection.execute(delete(User).where(User.id.in_([good, bad])))
    finally:
        engine.dispose()
