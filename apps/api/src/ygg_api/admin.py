"""``ygg-admin``: operator commands."""

import argparse
import asyncio
import logging
import sys
from collections.abc import Awaitable, Callable

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import db, migrations
from ygg_api.auth.keys import reset_identity
from ygg_api.auth.models import User
from ygg_api.auth.users import get_or_create_user, normalize_email
from ygg_api.errors import ProblemError
from ygg_api.logs import configure_logging
from ygg_api.projects.routes import CreateProject, create_shell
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


async def _in_session[T](settings: Settings, run: Callable[[AsyncSession], Awaitable[T]]) -> T:
    async with db.open_database(settings) as pool:
        engine = db.create_engine(pool)
        try:
            async with db.create_sessionmaker(engine)() as session:
                return await run(session)
        finally:
            await engine.dispose()


async def create_account(settings: Settings, email: str, *, superadmin: bool = False) -> None:
    """Create the account if needed and, with ``superadmin``, promote it (idempotent).

    It never demotes: ``create-user`` on an existing superadmin leaves it one.
    """

    async def run(session: AsyncSession) -> str:
        user = await get_or_create_user(session, email)
        user.is_superadmin = user.is_superadmin or superadmin
        await session.commit()
        return str(user.id)

    user_id = await _in_session(settings, run)
    logger.info("Superadmin ready" if superadmin else "User ready", extra={"user_id": user_id})


async def create_project(settings: Settings, body: CreateProject) -> str:
    """Create a project shell for its first admin, as a superadmin would (on-prem path)."""

    async def run(session: AsyncSession) -> str:
        project = await create_shell(session, body, actor_id=None)
        await session.commit()
        return str(project.id)

    project_id = await _in_session(settings, run)
    logger.info("Project shell created", extra={"project_id": project_id})
    return project_id


async def reset_account_identity(settings: Settings, email: str) -> None:
    """Clear an account's identity keys (``reset_identity``), as a superadmin does after
    verifying the person out of band."""

    async def run(session: AsyncSession) -> str:
        user = await session.scalar(select(User).where(User.email == normalize_email(email)))
        if user is None:
            raise ProblemError(404, "not-found", f"No account {email}.")
        await reset_identity(session, user, actor_id=None)
        await session.commit()
        return str(user.id)

    user_id = await _in_session(settings, run)
    logger.info("Identity reset", extra={"user_id": user_id})


def _create_user(settings: Settings, args: argparse.Namespace) -> None:
    asyncio.run(create_account(settings, args.email))


def _create_superadmin(settings: Settings, args: argparse.Namespace) -> None:
    asyncio.run(create_account(settings, args.email, superadmin=True))


def _create_project(settings: Settings, args: argparse.Namespace) -> None:
    try:
        body = CreateProject(slug=args.slug, title=args.title, admin_email=args.admin_email)
        print(asyncio.run(create_project(settings, body)))
    except ValidationError as exc:
        sys.exit(f"ygg-admin: {exc}")
    except ProblemError as exc:
        sys.exit(f"ygg-admin: {exc.slug}: {exc.detail}")


def _reset_identity(settings: Settings, args: argparse.Namespace) -> None:
    try:
        asyncio.run(reset_account_identity(settings, args.email))
    except ProblemError as exc:
        sys.exit(f"ygg-admin: {exc.slug}: {exc.detail}")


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

    user = commands.add_parser(
        "create-user",
        help="Create an account that signs in with an email code (for development and tests; "
        "invitations create accounts in normal use).",
    )
    user.add_argument("email", type=_email)
    user.set_defaults(run=_create_user)

    superadmin = commands.add_parser(
        "create-superadmin",
        help="Create an account (or take an existing one) and make it a superadmin. It signs "
        "in with an email code, must register a passkey, and from then on signs in with it.",
    )
    superadmin.add_argument("email", type=_email)
    superadmin.set_defaults(run=_create_superadmin)

    project = commands.add_parser(
        "create-project",
        help="Create a project shell and make an account its first admin, who then keys it "
        "from the web app (as a superadmin does in the console). Prints the project ID.",
    )
    project.add_argument("--slug", required=True)
    project.add_argument("--title", required=True)
    project.add_argument("--admin-email", required=True, type=_email)
    project.set_defaults(run=_create_project)

    reset = commands.add_parser(
        "reset-identity",
        help="Clear an account's identity keys after verifying the person out of band. Their "
        "projects wait until an admin compares safety codes with them and shares the key again.",
    )
    reset.add_argument("email", type=_email)
    reset.set_defaults(run=_reset_identity)

    args = parser.parse_args(argv)
    settings = get_settings()
    configure_logging(settings.log_level)
    args.run(settings, args)
