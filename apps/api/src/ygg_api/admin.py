"""``ygg-admin``: operator commands."""

import argparse
import asyncio
import logging

from ygg_api import db, migrations
from ygg_api.auth.users import get_or_create_user, normalize_email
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


async def create_superadmin(settings: Settings, email: str) -> None:
    """Create the account if needed and make it a superadmin (idempotent)."""
    async with db.open_database(settings) as pool:
        engine = db.create_engine(pool)
        try:
            async with db.create_sessionmaker(engine)() as session:
                user = await get_or_create_user(session, email)
                user.is_superadmin = True
                await session.commit()
        finally:
            await engine.dispose()
    logger.info("Superadmin ready", extra={"user_id": str(user.id)})


def _create_superadmin(settings: Settings, args: argparse.Namespace) -> None:
    asyncio.run(create_superadmin(settings, args.email))


def _email(value: str) -> str:
    try:
        return normalize_email(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(str(exc)) from exc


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

    superadmin = commands.add_parser(
        "create-superadmin",
        help="Create an account (or take an existing one) and make it a superadmin. It signs "
        "in with an email code, must register a passkey, and from then on signs in with it.",
    )
    superadmin.add_argument("email", type=_email)
    superadmin.set_defaults(run=_create_superadmin)

    args = parser.parse_args(argv)
    settings = get_settings()
    configure_logging(settings.log_level)
    args.run(settings, args)
