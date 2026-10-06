"""Request size limits and the API's own response headers (ygg_api.hardening)."""

from collections.abc import AsyncIterator

import httpx2

from ygg_api.settings import Settings

PROBLEM = "urn:ygg:problem:content-too-large"


async def test_oversized_bodies_are_refused(client: httpx2.AsyncClient, settings: Settings) -> None:
    limit = settings.max_request_bytes
    declared = await client.post(
        "/v1/auth/otp",
        content=b"x" * (limit + 1),
        headers={"Content-Type": "application/json"},
    )
    assert declared.status_code == 413
    assert declared.json()["type"] == PROBLEM
    assert declared.headers["cache-control"] == "no-store"

    async def chunks() -> AsyncIterator[bytes]:
        # Without Content-Length: refused once the bytes read pass the limit.
        for _ in range(limit // 2**20 + 1):
            yield b" " * 2**20

    streamed = await client.post(
        "/v1/auth/otp", content=chunks(), headers={"Content-Type": "application/json"}
    )
    assert streamed.status_code == 413
    assert streamed.json()["type"] == PROBLEM

    # A body within the limit reaches the route (and fails its validation).
    small = await client.post("/v1/auth/otp", json={"email": "not an address"})
    assert small.status_code == 422


async def test_responses_are_not_cached_or_sniffed(client: httpx2.AsyncClient) -> None:
    for response in (
        await client.get("/v1/health"),
        await client.get("/v1/me"),  # 401
        await client.post("/v1/auth/otp", json={}, headers={"Origin": "https://evil.example"}),
    ):
        assert response.headers["cache-control"] == "no-store", response.url
        assert response.headers["x-content-type-options"] == "nosniff", response.url
