"""``ygg-admin``: operator commands."""

import argparse
import asyncio
import logging

from ygg_api import migrations
from ygg_api.logs import configure_logging
from ygg_api.settings import Settings, get_settings
from ygg_api.storage import Storage

logger = logging.getLogger("ygg_api.admin")


def _migrate(settings: Settings, _: argparse.Namespace) -> None:
    migrations.upgrade(settings.database_url)
    logger.info("Database at the latest migration")


def _storage_bootstrap(settings: Settings, _: argparse.Namespace) -> None:
    asyncio.run(Storage.from_settings(settings).bootstrap(settings.web_origins))
    logger.info(
        "Bucket configured",
        extra={"bucket": settings.s3_bucket, "web_origins": settings.web_origins},
    )


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="ygg-admin", description="Yggdrasil operator commands.")
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")
    commands.add_parser(
        "migrate", help="Upgrade the database schema to the latest migration."
    ).set_defaults(run=_migrate)
    commands.add_parser(
        "storage-bootstrap",
        help="Set the bucket CORS rules (from the web-origins setting) and the lifecycle rule "
        "that aborts incomplete multipart uploads.",
    ).set_defaults(run=_storage_bootstrap)

    args = parser.parse_args(argv)
    settings = get_settings()
    configure_logging(settings.log_level)
    args.run(settings, args)
