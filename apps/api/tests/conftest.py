"""Test harness for the API, on the compose services (`make dev-up`).

- ``settings``: the developer settings, pointed at a fresh database created and migrated once
  per test session and dropped afterwards.
- Every test starts from empty tables: the ones it wrote are truncated after it.
- ``app`` (session): the application with its lifespan running; ``client``: an async HTTP
  client calling it in-process.
- ``s3_prefix``: a key prefix unique to the test; objects under it are deleted afterwards.
"""

import uuid
from collections.abc import AsyncIterator, Iterator

import httpx2
import psycopg
import pytest
from fastapi import FastAPI
from psycopg import sql
from sqlalchemy.engine import make_url

from ygg_api import migrations
from ygg_api.app import create_app
from ygg_api.settings import Settings, get_settings
from ygg_api.storage import Storage

# Tables filled by migrations would lose their rows to truncation; list them here.
KEEP_TABLES = frozenset({"alembic_version"})


@pytest.fixture(scope="session")
def settings() -> Iterator[Settings]:
    base = get_settings()
    name = f"ygg_test_{uuid.uuid4().hex[:12]}"
    url = make_url(base.database_url).set(database=name).render_as_string(hide_password=False)
    with psycopg.connect(base.database_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    try:
        migrations.upgrade(url)
        yield base.model_copy(update={"database_url": url})
    finally:
        with psycopg.connect(base.database_url, autocommit=True) as conn:
            conn.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))


@pytest.fixture(autouse=True)
async def _empty_tables(settings: Settings) -> AsyncIterator[None]:
    yield
    async with await psycopg.AsyncConnection.connect(settings.database_url) as conn:
        rows = await conn.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
        tables = [name for (name,) in await rows.fetchall() if name not in KEEP_TABLES]
        if tables:
            await conn.execute(
                sql.SQL("TRUNCATE {} RESTART IDENTITY CASCADE").format(
                    sql.SQL(", ").join(map(sql.Identifier, tables))
                )
            )


@pytest.fixture(scope="session")
async def app(settings: Settings) -> AsyncIterator[FastAPI]:
    application = create_app(settings)
    async with application.router.lifespan_context(application):
        yield application


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[httpx2.AsyncClient]:
    # Unhandled errors come back as 500 responses, as in production.
    transport = httpx2.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx2.AsyncClient(transport=transport, base_url="http://test") as http:
        yield http


@pytest.fixture(scope="session")
def storage(settings: Settings) -> Storage:
    return Storage.from_settings(settings)


@pytest.fixture
async def s3_prefix(storage: Storage) -> AsyncIterator[str]:
    prefix = f"test/{uuid.uuid7()}/"
    yield prefix
    listing = storage.client.get_paginator("list_objects_v2")
    for page in listing.paginate(Bucket=storage.bucket, Prefix=prefix):
        for item in page.get("Contents", []):
            await storage.delete(item["Key"])
