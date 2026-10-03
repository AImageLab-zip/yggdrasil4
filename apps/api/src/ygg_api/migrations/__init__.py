"""Alembic migrations of the API database.

History is linear: one head, one migration per work package that needs one, and a migration
that has reached ``main`` is never edited. Create one from the repository root with
``uv run alembic revision --autogenerate --rev-id NNNN -m "summary"``.
"""

from alembic import command
from alembic.config import Config

SCRIPT_LOCATION = "ygg_api:migrations"


def config(database_url: str | None = None) -> Config:
    """Alembic configuration; ``database_url`` overrides the ``YGG_DATABASE_URL`` setting."""
    cfg = Config()
    cfg.set_main_option("script_location", SCRIPT_LOCATION)
    if database_url is not None:
        cfg.attributes["database_url"] = database_url
    return cfg


def upgrade(database_url: str, revision: str = "head") -> None:
    command.upgrade(config(database_url), revision)
