from conftest import create_user
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ygg_api.admin import create_account
from ygg_api.auth.models import User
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
