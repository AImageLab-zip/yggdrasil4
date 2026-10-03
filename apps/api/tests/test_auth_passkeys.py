import base64
from typing import Any

import httpx2
from conftest import WEB_ORIGIN, ClientFactory, CodeReader, SignIn
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from webauthn_soft import SoftAuthenticator, b64url

from ygg_api.auth.models import Passkey, User, UserStatus


def problem_type(response: httpx2.Response) -> str:
    slug: str = response.json()["type"]
    return slug.removeprefix("urn:ygg:problem:")


async def register(
    http: httpx2.AsyncClient, authenticator: SoftAuthenticator, **kwargs: Any
) -> httpx2.Response:
    started = (await http.post("/v1/me/passkeys/options")).json()
    return await http.post(
        "/v1/me/passkeys",
        json={
            "challengeId": started["challengeId"],
            "credential": authenticator.register(started["options"], **kwargs),
            "name": "Laptop",
        },
    )


async def passkey_sign_in(
    http: httpx2.AsyncClient, authenticator: SoftAuthenticator, **kwargs: Any
) -> httpx2.Response:
    started = (await http.post("/v1/auth/passkey/options")).json()
    return await http.post(
        "/v1/auth/passkey/verify",
        json={
            "challengeId": started["challengeId"],
            "credential": authenticator.authenticate(started["options"], **kwargs),
        },
    )


async def test_register_then_sign_in_with_a_passkey(
    sign_in: SignIn, make_client: ClientFactory
) -> None:
    http, body = await sign_in()
    authenticator = SoftAuthenticator(WEB_ORIGIN)

    options = (await http.post("/v1/me/passkeys/options")).json()["options"]
    assert options["rp"] == {"id": "localhost", "name": "Yggdrasil"}
    assert options["authenticatorSelection"]["residentKey"] == "required"
    assert options["authenticatorSelection"]["userVerification"] == "required"
    registered = await register(http, authenticator)
    assert registered.status_code == 201, registered.text
    passkey = registered.json()
    assert passkey["prf"] is True
    assert passkey["backedUp"] is True
    assert passkey["name"] == "Laptop"
    assert passkey["aaguid"] == "00000000-0000-0000-0000-000000000000"

    again = (await http.post("/v1/me/passkeys/options")).json()["options"]
    assert [c["id"] for c in again["excludeCredentials"]] == [b64url(authenticator.credential_id)]

    async with make_client() as fresh:
        signed_in = await passkey_sign_in(fresh, authenticator)
        assert signed_in.status_code == 200, signed_in.text
        assert signed_in.json()["email"] == body["user"]["email"]
        sessions = (await fresh.get("/v1/me/sessions")).json()
        assert next(s for s in sessions if s["current"])["method"] == "passkey"
        listed = (await fresh.get("/v1/me/passkeys")).json()
    assert len(listed) == 1
    assert listed[0]["lastUsedAt"] is not None
    assert base64.b64decode(listed[0]["credentialId"]) == authenticator.credential_id


async def test_prf_support_is_recorded_as_reported(sign_in: SignIn) -> None:
    http, _ = await sign_in()
    registered = await register(http, SoftAuthenticator(WEB_ORIGIN, synced=False), prf=False)
    assert registered.status_code == 201
    assert registered.json()["prf"] is False
    assert registered.json()["backedUp"] is False


async def test_rejects_wrong_origin_replayed_challenge_and_unknown_credentials(
    sign_in: SignIn, make_client: ClientFactory
) -> None:
    http, _ = await sign_in()
    authenticator = SoftAuthenticator(WEB_ORIGIN)

    wrong_origin = await register(http, authenticator, origin="https://evil.example")
    assert wrong_origin.status_code == 400
    assert problem_type(wrong_origin) == "passkey-invalid"

    started = (await http.post("/v1/me/passkeys/options")).json()
    credential = authenticator.register(started["options"])
    payload = {"challengeId": started["challengeId"], "credential": credential}
    assert (await http.post("/v1/me/passkeys", json=payload)).status_code == 201
    replayed = await http.post("/v1/me/passkeys", json=payload)
    assert replayed.status_code == 400

    async with make_client() as fresh:
        stranger = await passkey_sign_in(fresh, SoftAuthenticator(WEB_ORIGIN))
        assert stranger.status_code == 400
        assert (await fresh.get("/v1/me")).status_code == 401

        started = (await fresh.post("/v1/auth/passkey/options")).json()
        assertion = authenticator.authenticate(started["options"])
        payload = {"challengeId": started["challengeId"], "credential": assertion}
        assert (await fresh.post("/v1/auth/passkey/verify", json=payload)).status_code == 200
        assert (await fresh.post("/v1/auth/passkey/verify", json=payload)).status_code == 400


async def test_passkeys_can_be_deleted_only_by_their_owner(sign_in: SignIn) -> None:
    owner, _ = await sign_in()
    stranger, _ = await sign_in()
    passkey = (await register(owner, SoftAuthenticator(WEB_ORIGIN))).json()

    assert (await stranger.delete(f"/v1/me/passkeys/{passkey['id']}")).status_code == 404
    assert (await owner.delete(f"/v1/me/passkeys/{passkey['id']}")).status_code == 204
    assert (await owner.get("/v1/me/passkeys")).json() == []


async def test_suspended_account_cannot_sign_in_with_a_passkey(
    sign_in: SignIn, make_client: ClientFactory, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    http, body = await sign_in()
    authenticator = SoftAuthenticator(WEB_ORIGIN)
    await register(http, authenticator)
    async with sessionmaker() as db:
        await db.execute(
            update(User)
            .where(User.email == body["user"]["email"])
            .values(status=UserStatus.SUSPENDED)
        )
        await db.commit()

    async with make_client() as fresh:
        refused = await passkey_sign_in(fresh, authenticator)
    assert refused.status_code == 403
    assert problem_type(refused) == "account-suspended"


async def test_superadmin_must_register_and_then_use_a_passkey(
    sign_in: SignIn,
    make_client: ClientFactory,
    queued_code: CodeReader,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    http, body = await sign_in(is_superadmin=True)
    email = body["user"]["email"]
    assert body["user"]["passkeyRequired"] is True
    assert body["user"]["isSuperadmin"] is True

    # Without a passkey the session can see itself and register one, nothing else.
    assert (await http.get("/v1/me")).json()["passkeyRequired"] is True
    blocked = await http.get("/v1/me/sessions")
    assert blocked.status_code == 403
    assert problem_type(blocked) == "passkey-required"
    assert (await http.get("/v1/me/keys")).status_code == 403
    authenticator = SoftAuthenticator(WEB_ORIGIN)
    assert (await register(http, authenticator)).status_code == 201
    assert (await http.get("/v1/me/sessions")).status_code == 403  # still an OTP session

    # From now on an email code no longer signs the superadmin in.
    async with make_client() as other:
        await other.post("/v1/auth/otp", json={"email": email, "purpose": "sign-in"})
        refused = await other.post(
            "/v1/auth/otp/verify",
            json={"email": email, "purpose": "sign-in", "code": await queued_code(email)},
        )
        assert refused.status_code == 403
        assert problem_type(refused) == "passkey-required"
        assert (await other.get("/v1/me")).status_code == 401

        signed_in = await passkey_sign_in(other, authenticator)
        assert signed_in.status_code == 200
        assert signed_in.json()["passkeyRequired"] is False
        assert (await other.get("/v1/me/sessions")).status_code == 200

    async with sessionmaker() as db:
        count = len(list(await db.scalars(select(Passkey.id))))
    assert count == 1
