"""``ygg-admin``: operator commands."""

import argparse
import asyncio
import logging
import sys
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field, ValidationError
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit, db, migrations
from ygg_api.annotations.models import Method
from ygg_api.annotations.service import Payload, References, Target, insert_processor_result
from ygg_api.auth.keys import reset_identity, restore_keys
from ygg_api.auth.models import User
from ygg_api.auth.users import get_or_create_user, normalize_email
from ygg_api.errors import ProblemError
from ygg_api.garage import GarageAdmin
from ygg_api.instance.health import WORKER_ALIVE
from ygg_api.logs import configure_logging
from ygg_api.projects.models import Project
from ygg_api.projects.routes import CreateProject, create_shell
from ygg_api.schema import ApiModel
from ygg_api.settings import Settings, get_settings
from ygg_api.storage import Storage

logger = logging.getLogger("ygg_api.admin")


def _migrate(settings: Settings, _: argparse.Namespace) -> None:
    migrations.upgrade(settings.database_dsn)
    logger.info("Database at the latest migration")


def _storage_bootstrap(settings: Settings, _: argparse.Namespace) -> None:
    buckets = (settings.s3_bucket, settings.s3_export_bucket)
    if settings.garage_admin_url is not None and settings.garage_admin_token is not None:
        garage = GarageAdmin(
            settings.garage_admin_url, settings.garage_admin_token.get_secret_value()
        )
        for bucket in buckets:
            garage.provision(
                access_key_id=settings.s3_access_key_id,
                secret_access_key=settings.s3_secret_access_key.get_secret_value(),
                bucket=bucket,
            )
        logger.info(
            "Garage key and buckets provisioned",
            extra={"buckets": buckets, "access_key_id": settings.s3_access_key_id},
        )

    async def configure() -> None:
        await Storage.from_settings(settings).bootstrap(settings.web_origins)
        await Storage.for_exports(settings).bootstrap_exports(
            settings.web_origins, settings.export_build_timeout_hours
        )

    asyncio.run(configure())
    logger.info(
        "Buckets configured",
        extra={"buckets": buckets, "web_origins": settings.web_origins},
    )


async def worker_alive(settings: Settings) -> bool:
    """Whether a job worker sent a heartbeat recently (as the console's health page counts)."""

    async def run(session: AsyncSession) -> bool:
        since = datetime.now(UTC) - WORKER_ALIVE
        alive = await session.scalar(
            text("SELECT count(*) FROM procrastinate_workers WHERE last_heartbeat >= :since"),
            {"since": since},
        )
        return bool(alive)

    return await _in_session(settings, run)


def _check_worker(settings: Settings, _: argparse.Namespace) -> None:
    if not asyncio.run(worker_alive(settings)):
        sys.exit("ygg-admin: no job worker sent a heartbeat in the last minute")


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


async def restore_account_keys(settings: Settings, email: str) -> None:
    """Put back the keys an account's last change replaced (``restore_keys``), for a person who
    lost a new recovery code or removed a way to unlock by mistake. Audited."""

    async def run(session: AsyncSession) -> str:
        user = await session.scalar(
            select(User).where(User.email == normalize_email(email)).with_for_update()
        )
        if user is None:
            raise ProblemError(404, "not-found", f"No account {email}.")
        await restore_keys(session, user, actor_id=None)
        await session.commit()
        return str(user.id)

    user_id = await _in_session(settings, run)
    logger.info("Keys restored", extra={"user_id": user_id})


class ProcessorResult(ApiModel):
    """A processor's output, as the results route (``processors.outputs``) writes it: ciphertext
    and the plaintext columns of spec §4 only, without a registered processor or job. For the
    E2E suite until a processor built on the SDK drives it (WP-30)."""

    project_id: uuid.UUID
    annotation_id: uuid.UUID
    processor: Annotated[str, Field(min_length=1, max_length=64)]
    """The processor's manifest ID."""
    processor_version: Annotated[str, Field(min_length=1, max_length=64)]
    job_id: uuid.UUID
    parameters_hash: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    """SHA-256 of the job's parameters, in hex."""
    method: Literal["automatic", "semi-automatic"] = "automatic"
    task: str
    """`task@manifestVersion`."""
    type: str
    target: Target
    payload: Payload
    """Sealed to the epoch public key (`keyMode: sealed`)."""
    assets: Annotated[References, Field(default_factory=list)]
    """Derived assets the body references, complete and filed under the target's series."""


async def write_processor_result(settings: Settings, result: ProcessorResult) -> str:
    """Write a processor's result as a `proposal` (or `accepted` when the task auto-accepts),
    audited, under the project row lock."""

    async def run(session: AsyncSession) -> str:
        project = await session.scalar(
            select(Project).where(Project.id == result.project_id).with_for_update()
        )
        if project is None:
            raise ProblemError(404, "not-found", f"No project {result.project_id}.")
        row = await insert_processor_result(
            session,
            project,
            annotation_id=result.annotation_id,
            processor=result.processor,
            processor_version=result.processor_version,
            job_id=result.job_id,
            parameters_hash=bytes.fromhex(result.parameters_hash),
            method=Method.SEMI_AUTOMATIC if result.method == "semi-automatic" else Method.AUTOMATIC,
            task_ref=result.task,
            type_=result.type,
            target=result.target,
            payload=result.payload,
            assets=result.assets,
        )
        await audit.append(
            session,
            "annotation.create",
            actor_id=None,
            object_id=row.id,
            project_id=project.id,
            site_id=row.site_id,
        )
        await session.commit()
        return str(row.id)

    annotation_id = await _in_session(settings, run)
    logger.info("Processor result written", extra={"annotation_id": annotation_id})
    return annotation_id


def _dev_processor_result(settings: Settings, args: argparse.Namespace) -> None:
    try:
        text = sys.stdin.read() if args.file == "-" else Path(args.file).read_text()
        print(
            asyncio.run(write_processor_result(settings, ProcessorResult.model_validate_json(text)))
        )
    except ValidationError as exc:
        sys.exit(f"ygg-admin: {exc}")
    except ProblemError as exc:
        sys.exit(f"ygg-admin: {exc.slug}: {exc.detail}")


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


def _restore_keys(settings: Settings, args: argparse.Namespace) -> None:
    try:
        asyncio.run(restore_account_keys(settings, args.email))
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
        help="Set the CORS rules (from the web-origins setting) and lifecycle rules of the "
        "asset and export buckets; with YGG_GARAGE_ADMIN_URL, first create both buckets and "
        "import the S3 key on that Garage server.",
    ).set_defaults(run=_storage_bootstrap)
    commands.add_parser(
        "check-worker",
        help="Exit with an error unless a job worker sent a heartbeat in the last minute (the "
        "worker container's health check).",
    ).set_defaults(run=_check_worker)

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

    restore = commands.add_parser(
        "restore-keys",
        help="Put back the keys an account's last change replaced (a lost new recovery code, a "
        "way to unlock removed by mistake), from the last few kept. Running it again undoes it. "
        "The identity stays the same, so projects need nothing.",
    )
    restore.add_argument("email", type=_email)
    restore.set_defaults(run=_restore_keys)

    result = commands.add_parser(
        "dev-processor-result",
        help="Write a processor's result (a JSON ProcessorResult: ciphertext and plaintext IDs) "
        "as the processor API's results route does, without a registered processor or job. For "
        "development and the E2E suite. Prints the annotation ID.",
    )
    result.add_argument("file", help="the JSON file, or - for standard input")
    result.set_defaults(run=_dev_processor_result)

    args = parser.parse_args(argv)
    settings = get_settings()
    configure_logging(settings.log_level)
    args.run(settings, args)
