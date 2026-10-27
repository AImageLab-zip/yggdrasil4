"""Retention of idle demo accounts (ygg_api.instance.retention.purge_demo_accounts): off by
default, demo accounts only, never members, and audited."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from conftest import NewProject, SignIn, create_user
from pydantic import ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_demo_projects import demo_ring, visitor
from test_members import Keyring, new_email

from ygg_api.audit import AuditEvent
from ygg_api.auth.models import AccountTier, Session, User, UserStatus
from ygg_api.instance import retention
from ygg_api.projects.models import Membership
from ygg_api.settings import Settings

DAYS = 60
LONG_AGO = timedelta(days=DAYS + 5)


def only_demo(settings: Settings, days: int | None = DAYS) -> Settings:
    """The test settings with only the demo accounts' period, so nothing else is swept."""
    return settings.model_copy(
        update={
            "tombstone_retention_days": None,
            "project_request_retention_days": None,
            "demo_account_retention_days": days,
        }
    )


async def make_idle(
    sessionmaker: async_sessionmaker[AsyncSession], user_id: uuid.UUID, **fields: object
) -> None:
    """Move an account's creation, last sign-in and sessions back past the period."""
    then = datetime.now(UTC) - LONG_AGO
    async with sessionmaker() as db:
        await db.execute(
            update(User)
            .where(User.id == user_id)
            .values(**{"created_at": then, "last_sign_in_at": then, **fields})
        )
        await db.execute(
            update(Session)
            .where(Session.user_id == user_id)
            .values(created_at=then, last_seen_at=then, expires_at=then + timedelta(days=14))
        )
        await db.commit()


async def exists(sessionmaker: async_sessionmaker[AsyncSession], user_id: uuid.UUID) -> bool:
    async with sessionmaker() as db:
        return await db.get(User, user_id) is not None


async def purge_events(
    sessionmaker: async_sessionmaker[AsyncSession], user_id: uuid.UUID
) -> list[AuditEvent]:
    async with sessionmaker() as db:
        return list(
            await db.scalars(
                select(AuditEvent).where(
                    AuditEvent.action == "user.purge", AuditEvent.object_id == user_id
                )
            )
        )


async def sweep(sessionmaker: async_sessionmaker[AsyncSession], settings: Settings) -> int:
    async with sessionmaker() as db:
        return (await retention.apply_retention(db, settings)).demo_accounts


async def test_only_idle_demo_accounts_that_never_joined_are_deleted(
    new_project: NewProject,
    sign_in: SignIn,
    sessionmaker: async_sessionmaker[AsyncSession],
    settings: Settings,
) -> None:
    # Deleted: idle demo accounts, signed in long ago (with keys and a session) or never.
    _, idle, _ = await visitor(sign_in, sessionmaker)
    await make_idle(sessionmaker, idle)
    never = (await create_user(sessionmaker, new_email(), tier=AccountTier.DEMO)).id
    await make_idle(sessionmaker, never, last_sign_in_at=None)

    # Kept: the same idle account in the standard tier, with keys or without.
    _, standard, _ = await visitor(sign_in, sessionmaker, tier=AccountTier.STANDARD)
    await make_idle(sessionmaker, standard)
    bare = (await create_user(sessionmaker, new_email())).id
    await make_idle(sessionmaker, bare, last_sign_in_at=None)

    # Kept: demo accounts used recently, still in an open session, suspended or superadmins.
    _, recent, _ = await visitor(sign_in, sessionmaker)
    _, open_session, _ = await visitor(sign_in, sessionmaker)
    await make_idle(sessionmaker, open_session)
    async with sessionmaker() as db:
        await db.execute(
            update(Session)
            .where(Session.user_id == open_session)
            .values(last_seen_at=func.now(), expires_at=func.now() + timedelta(days=14))
        )
        await db.commit()
    _, suspended, _ = await visitor(sign_in, sessionmaker)
    await make_idle(sessionmaker, suspended, status=UserStatus.SUSPENDED)
    _, superadmin, _ = await visitor(sign_in, sessionmaker)
    await make_idle(sessionmaker, superadmin, is_superadmin=True)

    # Kept: demo accounts in a project in any way: an active member, an invitee who has not
    # signed in yet, a visitor whose join request waits, and a project's creator whose
    # membership row is gone (its signed log records still name it).
    ring = await demo_ring(new_project, sessionmaker)
    member = await ring.join(sign_in, role="annotator")
    await make_idle(sessionmaker, member.id, tier=AccountTier.DEMO)
    invited, _ = await ring.invite(new_email(), "annotator")
    assert invited.status_code == 201, invited.text
    async with sessionmaker() as db:
        invitee = await db.scalar(
            select(Membership.user_id).where(
                Membership.project_id == ring.setup.id, Membership.state == "invited"
            )
        )
    assert invitee is not None
    await make_idle(sessionmaker, invitee, tier=AccountTier.DEMO, last_sign_in_at=None)
    http, asking, _ = await visitor(sign_in, sessionmaker)
    asked = await http.post(f"{ring.url}/join-requests")
    assert asked.status_code == 204, asked.text
    await make_idle(sessionmaker, asking)
    creator = Keyring(await new_project()).setup.admin_id
    async with sessionmaker() as db:
        await db.execute(delete(Membership).where(Membership.user_id == creator))
        await db.commit()
    await make_idle(sessionmaker, creator, tier=AccountTier.DEMO)

    kept = (
        standard,
        bare,
        recent,
        open_session,
        suspended,
        superadmin,
        member.id,
        invitee,
        asking,
        creator,
    )

    # Off by default: nothing is deleted.
    assert settings.demo_account_retention_days is None
    assert await sweep(sessionmaker, only_demo(settings, None)) == 0
    assert await exists(sessionmaker, idle) and await exists(sessionmaker, never)

    # A period longer than their idleness keeps them too.
    assert await sweep(sessionmaker, only_demo(settings, DAYS + 30)) == 0
    assert await exists(sessionmaker, idle)

    # With the period: the two idle demo accounts go, with their sessions, audited.
    assert await sweep(sessionmaker, only_demo(settings)) >= 2
    for user_id in (idle, never):
        assert not await exists(sessionmaker, user_id)
        events = await purge_events(sessionmaker, user_id)
        assert [(e.project_id, e.actor_id) for e in events] == [(None, None)]
    async with sessionmaker() as db:
        assert not await db.scalar(select(func.count()).where(Session.user_id == idle))
    for user_id in kept:
        assert await exists(sessionmaker, user_id), user_id
        assert await purge_events(sessionmaker, user_id) == []
    async with sessionmaker() as db:
        rows = await db.execute(select(User.id, User.tier).where(User.id.in_(kept)))
        tiers = {user_id: tier for user_id, tier in rows}
    assert tiers[standard] == tiers[bare] == AccountTier.STANDARD

    # The next sweep finds nothing new among them.
    await sweep(sessionmaker, only_demo(settings))
    for user_id in kept:
        assert await exists(sessionmaker, user_id), user_id


def test_the_demo_account_period_is_off_by_default_and_at_least_30_days(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from test_settings import REQUIRED

    monkeypatch.delenv("YGG_DEMO_ACCOUNT_RETENTION_DAYS", raising=False)
    assert Settings(_env_file=None, **REQUIRED).demo_account_retention_days is None
    for value, expected in (("", None), ("0", None), ("30", 30), ("180", 180)):
        monkeypatch.setenv("YGG_DEMO_ACCOUNT_RETENTION_DAYS", value)
        assert Settings(_env_file=None, **REQUIRED).demo_account_retention_days == expected
    monkeypatch.setenv("YGG_DEMO_ACCOUNT_RETENTION_DAYS", "29")
    with pytest.raises(ValidationError, match="at least 30"):
        Settings(_env_file=None, **REQUIRED)
