from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx2
import pytest
from fastapi import FastAPI

from ygg_api import __version__, health
from ygg_api.app import create_app
from ygg_api.settings import Settings


async def test_liveness_reports_ok_and_version(client: httpx2.AsyncClient) -> None:
    response = await client.get("/v1/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "version": __version__}


async def test_readiness_reports_database_and_storage(client: httpx2.AsyncClient) -> None:
    response = await client.get("/v1/health/ready")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok", "storage": "ok"}


@asynccontextmanager
async def running(app: FastAPI) -> AsyncIterator[httpx2.AsyncClient]:
    async with app.router.lifespan_context(app):
        transport = httpx2.ASGITransport(app=app)
        async with httpx2.AsyncClient(transport=transport, base_url="http://test") as http:
            yield http


# Nothing listens on port 1 of the loopback interface.
UNREACHABLE = "127.0.0.1:1"


@pytest.mark.parametrize(
    ("override", "expected"),
    [
        (
            {"database_url": f"postgresql://ygg:ygg@{UNREACHABLE}/ygg"},
            {"status": "unavailable", "database": "unavailable", "storage": "ok"},
        ),
        (
            {"s3_endpoint_url": f"http://{UNREACHABLE}"},
            {"status": "unavailable", "database": "ok", "storage": "unavailable"},
        ),
    ],
    ids=["database-down", "storage-down"],
)
async def test_readiness_names_the_unavailable_dependency(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    override: dict[str, str],
    expected: dict[str, str],
) -> None:
    monkeypatch.setattr(health, "READY_TIMEOUT_SECONDS", 0.5)
    app = create_app(settings.model_copy(update=override))

    async with running(app) as http:
        response = await http.get("/v1/health/ready")

    assert response.status_code == 503
    assert response.json() == expected
