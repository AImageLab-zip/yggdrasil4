"""Every error is RFC 9457 problem+json with a stable type, and requests carry an ID."""

from collections.abc import AsyncIterator

import httpx2
import pytest
from fastapi import APIRouter
from pydantic import BaseModel

from ygg_api.app import create_app
from ygg_api.errors import ProblemError
from ygg_api.settings import Settings

probe = APIRouter(prefix="/v1/probe")


class Item(BaseModel):
    title: str
    size: int


@probe.post("/items/{item_id}")
async def create_item(item_id: int, item: Item, limit: int = 10) -> Item:
    return item


@probe.get("/conflict")
async def conflict() -> None:
    raise ProblemError(409, "probe-conflict", "The probe is busy.")


@probe.get("/crash")
async def crash() -> None:
    raise RuntimeError("secret internals: /srv/ygg/db.py line 42")


@pytest.fixture
async def client(settings: Settings) -> AsyncIterator[httpx2.AsyncClient]:
    # Error handling needs no database or storage, so the lifespan does not run.
    app = create_app(settings)
    app.include_router(probe)
    transport = httpx2.ASGITransport(app=app, raise_app_exceptions=False)
    headers = {"Origin": settings.web_origins[0]}
    async with httpx2.AsyncClient(
        transport=transport, base_url="http://test", headers=headers
    ) as http:
        yield http


def assert_problem(response: httpx2.Response, status: int, slug: str) -> dict[str, object]:
    assert response.status_code == status
    assert response.headers["content-type"] == "application/problem+json"
    body: dict[str, object] = response.json()
    assert body["type"] == f"urn:ygg:problem:{slug}"
    assert body["status"] == status
    assert isinstance(body["title"], str)
    assert body["title"]
    return body


async def test_unknown_route_is_a_404_problem(client: httpx2.AsyncClient) -> None:
    body = assert_problem(await client.get("/v1/nowhere"), 404, "not-found")
    assert body == {"type": "urn:ygg:problem:not-found", "title": "Not Found", "status": 404}


async def test_wrong_method_is_a_405_problem(client: httpx2.AsyncClient) -> None:
    response = await client.delete("/v1/health")
    assert_problem(response, 405, "method-not-allowed")
    assert response.headers["allow"] == "GET"


async def test_validation_errors_point_at_each_invalid_input(
    client: httpx2.AsyncClient,
) -> None:
    response = await client.post(
        "/v1/probe/items/abc", params={"limit": "many"}, json={"size": "big"}
    )
    body = assert_problem(response, 422, "validation")
    errors = body["errors"]
    assert isinstance(errors, list)
    by_pointer = {e["pointer"]: e for e in errors}
    assert set(by_pointer) == {"/path/item_id", "/query/limit", "/body/title", "/body/size"}
    assert by_pointer["/body/title"]["code"] == "missing"
    assert all(isinstance(e["detail"], str) and e["detail"] for e in errors)


async def test_problem_error_keeps_its_slug_and_detail(client: httpx2.AsyncClient) -> None:
    body = assert_problem(await client.get("/v1/probe/conflict"), 409, "probe-conflict")
    assert body["detail"] == "The probe is busy."


async def test_unexpected_error_is_a_500_problem_without_internals(
    client: httpx2.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    response = await client.get("/v1/probe/crash", headers={"X-Request-ID": "trace-123"})

    body = assert_problem(response, 500, "internal")
    assert "secret internals" not in response.text
    assert "Traceback" not in response.text
    assert response.headers["x-request-id"] == "trace-123"
    assert body["detail"] == (
        "An unexpected error occurred. Quote the request ID when reporting it."
    )
    logged = [r for r in caplog.records if r.name == "ygg_api.errors"]
    assert logged
    assert logged[0].exc_info is not None
    assert getattr(logged[0], "request_id", None) == "trace-123"


async def test_request_id_is_echoed_or_generated(client: httpx2.AsyncClient) -> None:
    echoed = await client.get("/v1/health", headers={"X-Request-ID": "abc.DEF-1_2"})
    assert echoed.headers["x-request-id"] == "abc.DEF-1_2"

    replaced = await client.get("/v1/health", headers={"X-Request-ID": "bad id\twith spaces"})
    generated = replaced.headers["x-request-id"]
    assert generated != "bad id\twith spaces"
    assert len(generated) == 36
