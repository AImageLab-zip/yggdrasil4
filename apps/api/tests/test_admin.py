from conftest import create_user
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ygg_api.admin import create_superadmin
from ygg_api.auth.models import User
from ygg_api.settings import Settings


async def test_create_superadmin_creates_or_promotes(
    settings: Settings, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    await create_user(sessionmaker, "member@example.org")

    await create_superadmin(settings, " Root@Example.org ")
    await create_superadmin(settings, "root@example.org")  # idempotent
    await create_superadmin(settings, "member@example.org")

    async with sessionmaker() as db:
        users = {u.email: u.is_superadmin for u in await db.scalars(select(User))}
    assert users == {"root@example.org": True, "member@example.org": True}
