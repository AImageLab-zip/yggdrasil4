from datetime import timedelta

import httpx2
import pytest
from conftest import ClientFactory, SignIn
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ygg_api.auth.models import AccessToken, Session, User, UserStatus


def problem_type(response: httpx2.Response) -> str:
    slug: str = response.json()["type"]
    return slug.removeprefix("urn:ygg:problem:")


async def with_cookies(
    make_client: ClientFactory, url: str, *, method: str = "POST", **cookies: str
) -> httpx2.Response:
    """A request carrying exactly these cookies, from a client with an empty jar."""
    header = "; ".join(f"{k}={v}" for k, v in cookies.items())
    async with make_client() as http:
        return await http.request(method, url, headers={"Cookie": header})


async def test_refresh_rotates_both_tokens(sign_in: SignIn) -> None:
    http, _ = await sign_in()
    first_refresh = http.cookies["ygg_refresh"]
    first_access = http.cookies["ygg_access"]

    response = await http.post("/v1/auth/refresh")

    assert response.status_code == 204, response.text
    assert response.cookies["ygg_refresh"] != first_refresh
    assert response.cookies["ygg_access"] != first_access
    assert (await http.get("/v1/me")).status_code == 200


async def test_rotated_token_works_within_grace_without_rotating_again(
    sign_in: SignIn, make_client: ClientFactory
) -> None:
    http, _ = await sign_in()
    old = http.cookies["ygg_refresh"]
    assert (await http.post("/v1/auth/refresh")).status_code == 204

    concurrent = await with_cookies(make_client, "/v1/auth/refresh", ygg_refresh=old)

    assert concurrent.status_code == 204
    assert "ygg_access" in concurrent.cookies
    assert "ygg_refresh" not in concurrent.cookies  # the browser already holds the new one
    assert (await http.post("/v1/auth/refresh")).status_code == 204


async def test_reuse_after_grace_revokes_the_session(
    sign_in: SignIn,
    make_client: ClientFactory,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    http, _ = await sign_in()
    old = http.cookies["ygg_refresh"]
    assert (await http.post("/v1/auth/refresh")).status_code == 204
    async with sessionmaker() as db:
        await db.execute(update(Session).values(rotated_at=func.now() - timedelta(seconds=31)))
        await db.commit()

    reused = await with_cookies(make_client, "/v1/auth/refresh", ygg_refresh=old)

    assert reused.status_code == 401
    assert problem_type(reused) == "refresh-token-reused"
    assert any(c.startswith('ygg_refresh=""') for c in reused.headers.get_list("set-cookie"))
    current = await http.post("/v1/auth/refresh")
    assert current.status_code == 401
    assert problem_type(current) == "session-expired"
    assert (await http.get("/v1/me")).status_code == 401


async def test_unknown_refresh_token_is_refused(make_client: ClientFactory) -> None:
    async with make_client() as http:
        missing = await http.post("/v1/auth/refresh")
    forged = await with_cookies(make_client, "/v1/auth/refresh", ygg_refresh="forged")
    assert missing.status_code == forged.status_code == 401
    assert problem_type(forged) == "session-expired"


async def test_expired_access_token_is_refused_until_refresh(
    sign_in: SignIn, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    http, _ = await sign_in()
    async with sessionmaker() as db:
        await db.execute(update(AccessToken).values(expires_at=func.now()))
        await db.commit()

    expired = await http.get("/v1/me")
    assert expired.status_code == 401
    assert problem_type(expired) == "unauthenticated"
    assert (await http.post("/v1/auth/refresh")).status_code == 204
    assert (await http.get("/v1/me")).status_code == 200


async def test_logout_ends_the_session(sign_in: SignIn, make_client: ClientFactory) -> None:
    http, _ = await sign_in()
    refresh = http.cookies["ygg_refresh"]

    response = await http.post("/v1/auth/logout")

    assert response.status_code == 204
    assert "ygg_access" not in http.cookies
    assert "ygg_refresh" not in http.cookies
    assert (await http.get("/v1/me")).status_code == 401
    assert (
        await with_cookies(make_client, "/v1/auth/refresh", ygg_refresh=refresh)
    ).status_code == 401
    assert (await http.post("/v1/auth/logout")).status_code == 204  # idempotent


async def test_devices_are_listed_and_revocable(sign_in: SignIn) -> None:
    laptop, body = await sign_in()
    phone, _ = await sign_in(body["user"]["email"])
    stranger, _ = await sign_in()

    listed = (await laptop.get("/v1/me/sessions")).json()
    assert len(listed) == 2
    assert [s["current"] for s in listed].count(True) == 1
    current = next(s for s in listed if s["current"])
    other = next(s for s in listed if not s["current"])
    assert current["method"] == "otp"
    assert current["ipPrefix"] == "127.0.0.0/24"
    assert current["userAgent"].startswith("python-httpx")

    assert (await stranger.delete(f"/v1/me/sessions/{other['id']}")).status_code == 404
    assert (await laptop.delete(f"/v1/me/sessions/{other['id']}")).status_code == 204
    assert (await phone.get("/v1/me")).status_code == 401
    assert (await phone.post("/v1/auth/refresh")).status_code == 401
    assert len((await laptop.get("/v1/me/sessions")).json()) == 1

    own = await laptop.delete(f"/v1/me/sessions/{current['id']}")
    assert own.status_code == 204
    assert "ygg_access" not in laptop.cookies
    assert (await laptop.get("/v1/me")).status_code == 401


@pytest.mark.parametrize("origin", [None, "https://evil.example", "http://localhost:5174"])
async def test_unsafe_methods_need_the_web_origin(
    make_client: ClientFactory, origin: str | None
) -> None:
    async with make_client(origin=origin) as http:
        refused = await http.post(
            "/v1/auth/otp", json={"email": "a@example.org", "purpose": "sign-in"}
        )
        allowed = await http.get("/v1/health")

    assert refused.status_code == 403
    assert refused.headers["content-type"] == "application/problem+json"
    assert problem_type(refused) == "origin-not-allowed"
    assert "x-request-id" in refused.headers
    assert allowed.status_code == 200


async def test_suspension_blocks_existing_sessions(
    sign_in: SignIn, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    http, body = await sign_in()
    async with sessionmaker() as db:
        await db.execute(
            update(User).where(User.email == body["user"]["email"]).values(status="suspended")
        )
        await db.commit()

    me = await http.get("/v1/me")
    refreshed = await http.post("/v1/auth/refresh")

    assert me.status_code == refreshed.status_code == 403
    assert problem_type(me) == problem_type(refreshed) == "account-suspended"
    async with sessionmaker() as db:
        status = await db.scalar(select(User.status).where(User.email == body["user"]["email"]))
    assert status is UserStatus.SUSPENDED
