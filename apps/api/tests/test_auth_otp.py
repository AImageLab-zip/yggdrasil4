import re
import uuid

import httpx2
from conftest import ClientFactory, CodeReader, create_user
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ygg_api import jobs
from ygg_api.auth.models import OtpChallenge, UserStatus
from ygg_api.auth.otp import redeem_email_verification
from ygg_api.settings import Settings

MAILPIT = "http://127.0.0.1:8025/api/v1"


def new_email() -> str:
    return f"otp-{uuid.uuid4().hex[:10]}@example.org"


async def request_code(
    http: httpx2.AsyncClient, email: str, purpose: str = "sign-in"
) -> httpx2.Response:
    return await http.post("/v1/auth/otp", json={"email": email, "purpose": purpose})


async def verify(
    http: httpx2.AsyncClient, email: str, code: str, purpose: str = "sign-in"
) -> httpx2.Response:
    return await http.post(
        "/v1/auth/otp/verify", json={"email": email, "purpose": purpose, "code": code}
    )


def assert_invalid_code(response: httpx2.Response) -> None:
    assert response.status_code == 400, response.text
    assert response.json()["type"] == "urn:ygg:problem:otp-invalid"


def wrong(code: str) -> str:
    return f"{(int(code) + 1) % 1_000_000:06d}"


async def queued_jobs(sessionmaker: async_sessionmaker[AsyncSession], email: str) -> int:
    async with sessionmaker() as db:
        count = await db.scalar(
            text("SELECT count(*) FROM procrastinate_jobs WHERE args->>'to' = :to"), {"to": email}
        )
    return int(count or 0)


async def test_sign_in_happy_path_sets_session_cookies(
    client: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    queued_code: CodeReader,
) -> None:
    email = new_email()
    await create_user(sessionmaker, email)

    assert (await request_code(client, email.upper() + " ")).status_code == 202
    response = await verify(client, email, await queued_code(email))

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["purpose"] == "sign-in"
    assert body["user"]["email"] == email
    assert body["user"]["passkeyRequired"] is False
    assert body["user"]["hasKeys"] is False
    cookies = {c.split("=", 1)[0]: c for c in response.headers.get_list("set-cookie")}
    # `__Host-` names (WP-38): browsers accept them only from this host, Secure, with Path=/ and
    # no Domain, so a sibling host cannot plant or shadow them.
    for name in ("__Host-ygg_access", "__Host-ygg_refresh"):
        attributes = [a.strip() for a in cookies[name].lower().split(";")]
        assert "path=/" in attributes
        assert "httponly" in attributes
        assert "secure" in attributes
        assert "samesite=strict" in attributes
        assert not any(a.startswith("domain") for a in attributes)

    me = await client.get("/v1/me")
    assert me.status_code == 200
    assert me.json()["email"] == email


async def test_code_email_arrives_in_mailpit(
    client: httpx2.AsyncClient, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    email = new_email()
    await create_user(sessionmaker, email)
    assert (await request_code(client, email)).status_code == 202

    await jobs.app.run_worker_async(wait=False, install_signal_handlers=False, listen_notify=False)

    async with httpx2.AsyncClient(base_url=MAILPIT) as mailpit:
        found = (await mailpit.get("/search", params={"query": f'to:"{email}"'})).json()
        assert found["messages_count"] == 1
        message = (await mailpit.get(f"/message/{found['messages'][0]['ID']}")).json()
        await mailpit.request("DELETE", "/messages", json={"IDs": [message["ID"]]})
    assert message["Subject"] == "Yggdrasil sign-in code"
    assert message["HTML"]
    match = re.search(r"\b(\d{6})\b", message["Text"])
    assert match is not None
    response = await verify(client, email, match.group(1))
    assert response.status_code == 200, response.text


async def test_unknown_email_gets_the_same_response_and_no_code(
    client: httpx2.AsyncClient, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    known, unknown = new_email(), new_email()
    await create_user(sessionmaker, known)

    for_known = await request_code(client, known)
    for_unknown = await request_code(client, unknown)

    assert (for_known.status_code, for_known.content) == (for_unknown.status_code, b"")
    assert for_known.content == b""
    ignored = {"x-request-id", "date"}
    assert {k: v for k, v in for_known.headers.items() if k not in ignored} == {
        k: v for k, v in for_unknown.headers.items() if k not in ignored
    }
    assert await queued_jobs(sessionmaker, known) == 1
    assert await queued_jobs(sessionmaker, unknown) == 0
    assert_invalid_code(await verify(client, unknown, "123456"))


async def test_expired_code_is_refused(
    client: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    queued_code: CodeReader,
) -> None:
    email = new_email()
    await create_user(sessionmaker, email)
    await request_code(client, email)
    async with sessionmaker() as db:
        await db.execute(
            update(OtpChallenge)
            .where(OtpChallenge.email == email)
            .values(expires_at=func.now() - text("interval '1 second'"))
        )
        await db.commit()

    assert_invalid_code(await verify(client, email, await queued_code(email)))


async def test_fifth_wrong_attempt_burns_the_code(
    client: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    queued_code: CodeReader,
) -> None:
    email = new_email()
    await create_user(sessionmaker, email)
    await request_code(client, email)
    code = await queued_code(email)

    for _ in range(4):
        assert_invalid_code(await verify(client, email, wrong(code)))
    assert (await verify(client, email, code)).status_code == 200  # 4 misses leave it usable

    await request_code(client, email)
    code = await queued_code(email)
    for _ in range(5):
        assert_invalid_code(await verify(client, email, wrong(code)))
    assert_invalid_code(await verify(client, email, code))


async def test_code_is_single_use_and_replaced_by_a_new_one(
    client: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    queued_code: CodeReader,
) -> None:
    email = new_email()
    await create_user(sessionmaker, email)
    await request_code(client, email)
    first = await queued_code(email)
    await request_code(client, email)
    second = await queued_code(email)

    if first != second:
        assert_invalid_code(await verify(client, email, first))
    assert (await verify(client, email, second)).status_code == 200
    assert_invalid_code(await verify(client, email, second))


async def test_requests_are_limited_per_email(
    make_client: ClientFactory, settings: Settings
) -> None:
    email = new_email()
    for i in range(settings.otp_requests_per_email):
        async with make_client(ip=f"192.0.2.{i + 1}") as http:
            assert (await request_code(http, email)).status_code == 202

    async with make_client(ip="192.0.2.200") as http:
        limited = await request_code(http, email)
        other = await request_code(http, new_email())
    assert limited.status_code == 429
    assert limited.json()["type"] == "urn:ygg:problem:rate-limited"
    assert 0 < int(limited.headers["retry-after"]) <= settings.rate_limit_window_seconds
    assert other.status_code == 202


async def test_requests_and_checks_are_limited_per_ip(
    make_client: ClientFactory, settings: Settings
) -> None:
    async with make_client(ip="198.51.100.7") as http:
        for _ in range(settings.auth_requests_per_ip):
            assert (await request_code(http, new_email())).status_code == 202
        assert (await request_code(http, new_email())).status_code == 429

        for _ in range(settings.auth_requests_per_ip):
            assert_invalid_code(await verify(http, new_email(), "000000"))
        assert (await verify(http, new_email(), "000000")).status_code == 429

    async with make_client(ip="198.51.100.8") as http:
        assert (await request_code(http, new_email())).status_code == 202


async def test_verify_email_works_without_an_account(
    client: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    queued_code: CodeReader,
) -> None:
    email = new_email()
    assert (await request_code(client, email, "verify-email")).status_code == 202
    code = await queued_code(email)
    assert_invalid_code(await verify(client, email, code, "sign-in"))

    response = await verify(client, email, code, "verify-email")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["purpose"] == "verify-email"
    assert "__Host-ygg_access" not in response.cookies
    async with sessionmaker() as db:
        assert await redeem_email_verification(db, body["verificationToken"]) == email
        await db.commit()
    async with sessionmaker() as db:
        assert await redeem_email_verification(db, body["verificationToken"]) is None


async def test_suspended_account_cannot_sign_in(
    client: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
    queued_code: CodeReader,
) -> None:
    email = new_email()
    await create_user(sessionmaker, email, status=UserStatus.SUSPENDED)
    await request_code(client, email)

    response = await verify(client, email, await queued_code(email))

    assert response.status_code == 403
    assert response.json()["type"] == "urn:ygg:problem:account-suspended"
    async with sessionmaker() as db:
        used = await db.scalar(select(OtpChallenge.used_at).where(OtpChallenge.email == email))
    assert used is not None


async def test_malformed_input_is_a_validation_problem(client: httpx2.AsyncClient) -> None:
    bad_code = await verify(client, new_email(), "12345a")
    bad_email = await request_code(client, "not-an-email")
    assert bad_code.status_code == bad_email.status_code == 422
    assert bad_code.json()["errors"][0]["pointer"] == "/body/code"
    assert bad_email.json()["errors"][0]["pointer"] == "/body/email"
