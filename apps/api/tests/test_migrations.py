from alembic import command
from alembic.script import ScriptDirectory

from ygg_api import migrations
from ygg_api.settings import Settings


def test_history_has_exactly_one_head() -> None:
    script = ScriptDirectory.from_config(migrations.config())
    assert len(script.get_heads()) == 1


def test_models_match_the_migrated_schema(settings: Settings) -> None:
    # `settings` points at a database that `alembic upgrade head` built from nothing.
    command.check(migrations.config(settings.database_url))
