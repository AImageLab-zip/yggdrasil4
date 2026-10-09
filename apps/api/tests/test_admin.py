import subprocess
import sys
import uuid
from datetime import timedelta

import pytest
from conftest import create_user
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ygg_api.admin import create_account, create_project, worker_alive
from ygg_api.audit import AuditEvent
from ygg_api.auth.models import User
from ygg_api.errors import ProblemError
from ygg_api.projects.models import Membership, MembershipState, Project, ProjectStatus
from ygg_api.projects.routes import CreateProject
from ygg_api.settings import Settings


async def test_create_account_creates_or_promotes(
    settings: Settings, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    await create_user(sessionmaker, "member@example.org")

    await create_account(settings, " Root@Example.org ", superadmin=True)
    await create_account(settings, "root@example.org", superadmin=True)  # idempotent
    await create_account(settings, "member@example.org", superadmin=True)
    await create_account(settings, "plain@example.org")
    await create_account(settings, "root@example.org")  # never demotes

    async with sessionmaker() as db:
        users = {u.email: u.is_superadmin for u in await db.scalars(select(User))}
    assert users == {
        "root@example.org": True,
        "member@example.org": True,
        "plain@example.org": False,
    }


async def test_create_project_makes_a_shell_for_its_first_admin(
    settings: Settings, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    body = CreateProject(slug="demo", title="Demo", admin_email="first@example.org")
    project_id = await create_project(settings, body)

    async with sessionmaker() as db:
        project = await db.get_one(Project, uuid.UUID(project_id))
        admin = await db.scalar(select(User).where(User.email == "first@example.org"))
        assert admin is not None
        membership = await db.get_one(Membership, (project.id, admin.id))
        events = list(await db.scalars(select(AuditEvent).order_by(AuditEvent.seq)))
    assert (project.status, project.creator_id) == (ProjectStatus.SHELL, admin.id)
    assert (membership.role, membership.state) == ("admin", MembershipState.ACTIVE)
    assert {(e.project_id, e.action, e.actor_id) for e in events} == {
        (project.id, "project.create", None),
        (None, "project.create", None),
    }

    with pytest.raises(ProblemError) as taken:
        await create_project(settings, body)
    assert taken.value.slug == "slug-taken"


async def test_worker_alive_needs_a_recent_heartbeat(
    settings: Settings, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    assert not await worker_alive(settings)
    async with sessionmaker() as db:
        await db.execute(
            text("INSERT INTO procrastinate_workers (last_heartbeat) VALUES (now() - :age)"),
            {"age": timedelta(minutes=5)},
        )
        await db.commit()
    assert not await worker_alive(settings)
    async with sessionmaker() as db:
        await db.execute(text("INSERT INTO procrastinate_workers DEFAULT VALUES"))
        await db.commit()
    assert await worker_alive(settings)


def test_empty_settings_count_as_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    # The production compose file passes optional settings through even when they are empty.
    monkeypatch.setenv("YGG_METRICS_TOKEN", "")
    monkeypatch.setenv("YGG_SMTP_USERNAME", "")
    monkeypatch.setenv("YGG_S3_PUBLIC_ENDPOINT_URL", "")
    configured = Settings()
    assert configured.metrics_token is None
    assert configured.smtp_username is None
    assert configured.presign_endpoint_url == configured.s3_endpoint_url


def test_admin_loads_every_model() -> None:
    """WP-76: `ygg-admin sweep-exports` updates exports, whose rows reference processors; in a
    process of its own (not the app's), every model must be loaded, or the write fails."""
    probe = (
        "import ygg_api.admin\n"
        "from ygg_api.db import Base\n"
        "tables = {table.name for table in Base.metadata.sorted_tables}\n"
        "assert {'exports', 'processors', 'assets', 'annotations'} <= tables, tables\n"
    )
    subprocess.run([sys.executable, "-c", probe], check=True)  # noqa: S603 (our own code)
