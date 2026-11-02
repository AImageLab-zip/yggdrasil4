"""Starting over and device approval (specs/ygg1 §10, §11.6)."""

import base64
import hashlib
import os
import uuid
from datetime import timedelta
from typing import Any

import httpx2
from conftest import NewProject, SignIn
from signing import Identity
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_auth_keys import identity_keys, keys, problem_type

from ygg_api.audit import AuditEvent
from ygg_api.auth.approvals import normalize_code
from ygg_api.auth.models import DeviceApproval, User
from ygg_api.projects.models import Membership, MembershipState
from yggdrasil_processor.crypto import open_key, public_key_of, seal_key


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def commitment(user_id: str, request_id: str, public_key: bytes) -> bytes:
    return hashlib.sha256(
        b"YGG1-APPROVE\x01" + uuid.UUID(user_id).bytes + uuid.UUID(request_id).bytes + public_key
    ).digest()


async def keys_notices(sessionmaker: async_sessionmaker[AsyncSession], user_id: str) -> list[Any]:
    async with sessionmaker() as db:
        rows = await db.execute(
            text(
                "SELECT args FROM procrastinate_jobs WHERE task_name = 'auth.send_keys_notice' "
                "AND args->>'user_id' = :id"
            ),
            {"id": user_id},
        )
        return [row[0] for row in rows]


# --- Starting over ------------------------------------------------------------------------------


async def test_start_over_replaces_the_identity_and_tells_the_other_sessions(
    new_project: NewProject, sign_in: SignIn, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    setup = await new_project()
    email = (await setup.admin.get("/v1/me")).json()["email"]
    user_id = str(setup.admin_id)
    other, _ = await sign_in(email)
    async with sessionmaker() as db:
        # The fixture's identity has no slots and no time of change; give it one.
        updated = await db.scalar(
            update(User)
            .where(User.id == setup.admin_id)
            .values(keys_updated_at=func.now())
            .returning(User.keys_updated_at)
        )
        # A second admin, without whom the only admin could not start over.
        co_admin = User(email=f"co-admin-{uuid.uuid4().hex[:8]}@example.org")
        db.add(co_admin)
        await db.flush()
        db.add(
            Membership(
                project_id=setup.id,
                user_id=co_admin.id,
                role="admin",
                state=MembershipState.ACTIVE,
            )
        )
        await db.commit()
    assert updated is not None
    before = (await other.get("/v1/me")).json()
    assert before["keysReplacedAt"] is None

    fresh = identity_keys(Identity())
    started = await other.post(
        "/v1/me/keys/start-over", json={**fresh, "previous": updated.isoformat()}
    )
    assert started.status_code == 200, started.text
    assert started.json()["x25519"] == fresh["x25519"]
    assert started.json()["keyGeneration"] == before["keyGeneration"] + 1

    # The session that started over sees no notice; the other one, still signed in, does.
    assert (await other.get("/v1/me")).json()["keysReplacedAt"] is None
    me = (await setup.admin.get("/v1/me")).json()
    assert me["keysReplacedAt"] is not None
    assert (await setup.admin.get("/v1/me/keys")).json()["x25519"] == fresh["x25519"]
    [notice] = await keys_notices(sessionmaker, user_id)
    assert notice["started_over"] is True

    async with sessionmaker() as db:
        membership = await db.scalar(
            select(Membership).where(
                Membership.project_id == setup.id, Membership.user_id == setup.admin_id
            )
        )
        assert membership is not None
        assert membership.state == "awaiting_key"
        events = list(
            await db.scalars(
                select(AuditEvent).where(
                    AuditEvent.action == "user.identity-reset",
                    AuditEvent.object_id == setup.admin_id,
                )
            )
        )
    assert {e.project_id for e in events} == {setup.id, None}
    assert all(e.actor_id == setup.admin_id for e in events)


async def test_start_over_needs_the_latest_keys_and_a_new_identity(sign_in: SignIn) -> None:
    http, _ = await sign_in()
    fresh = identity_keys(Identity())
    missing = await http.post(
        "/v1/me/keys/start-over", json={**fresh, "previous": "2026-01-01T00:00:00Z"}
    )
    assert (missing.status_code, problem_type(missing)) == (404, "keys-not-set")

    identity = Identity()
    assert (await http.put("/v1/me/keys", json=identity_keys(identity))).status_code == 200
    stored = (await http.get("/v1/me/keys")).json()
    stale = await http.post(
        "/v1/me/keys/start-over", json={**fresh, "previous": "2026-01-01T00:00:00Z"}
    )
    assert (stale.status_code, problem_type(stale)) == (409, "keys-changed")
    same = await http.post(
        "/v1/me/keys/start-over",
        json={**identity_keys(identity), "previous": stored["updatedAt"]},
    )
    assert (same.status_code, problem_type(same)) == (409, "identity-exists")
    assert (await http.get("/v1/me/keys")).json()["x25519"] == stored["x25519"]


async def test_an_operator_reset_sends_the_notice_too(
    sign_in: SignIn, superadmin: httpx2.AsyncClient, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    http, body = await sign_in()
    user_id = body["user"]["id"]
    # No identity yet: nothing was replaced, so nobody is told.
    assert (await superadmin.post(f"/v1/admin/users/{user_id}/reset-identity")).status_code == 200
    assert await keys_notices(sessionmaker, user_id) == []
    http, _ = await sign_in(body["user"]["email"])
    assert (await http.put("/v1/me/keys", json=keys())).status_code == 200
    assert (await superadmin.post(f"/v1/admin/users/{user_id}/reset-identity")).status_code == 200
    [notice] = await keys_notices(sessionmaker, user_id)
    assert notice["started_over"] is False


# --- Device approval ----------------------------------------------------------------------------


async def two_devices(sign_in: SignIn) -> tuple[httpx2.AsyncClient, httpx2.AsyncClient, str]:
    """A trusted device with keys, and a new device of the same account."""
    trusted, body = await sign_in()
    assert (await trusted.put("/v1/me/keys", json=keys())).status_code == 200
    new, _ = await sign_in(body["user"]["email"])
    return trusted, new, body["user"]["id"]


async def test_a_trusted_device_approves_a_new_one(sign_in: SignIn) -> None:
    trusted, new, user_id = await two_devices(sign_in)
    private = os.urandom(32)
    public = public_key_of(private)
    request_id = str(uuid.uuid7())
    created = await new.post(
        "/v1/me/device-approvals",
        json={"id": request_id, "commitment": b64(commitment(user_id, request_id, public))},
    )
    assert created.status_code == 201, created.text
    code = created.json()["code"]
    assert len(code) == 8 and created.json()["mine"] is True

    # The person types the code on the trusted device, in any case and with a dash.
    typed = f"{code[:4].lower()}-{code[4:]}"
    found = await trusted.post("/v1/me/device-approvals/lookup", json={"code": typed})
    assert found.status_code == 200, found.text
    assert (found.json()["id"], found.json()["mine"], found.json()["publicKey"]) == (
        request_id,
        False,
        None,
    )
    url = f"/v1/me/device-approvals/{request_id}"
    nonce = os.urandom(32)
    assert (await trusted.post(f"{url}/nonce", json={"nonce": b64(nonce)})).status_code == 200
    revealed = await new.post(f"{url}/reveal", json={"publicKey": b64(public)})
    assert revealed.status_code == 200, revealed.text
    seen = (await trusted.get(url)).json()
    assert (seen["publicKey"], seen["nonce"]) == (b64(public), b64(nonce))

    bundle_key = os.urandom(32)
    wrapped = seal_key(
        public, bundle_key, purpose="device-approval", subject_id=request_id, epoch=1
    )
    approved = await trusted.post(f"{url}/approve", json={"wrapped": b64(wrapped)})
    assert approved.status_code == 200, approved.text
    received = base64.b64decode((await new.get(url)).json()["wrapped"])
    assert (
        open_key(private, received, purpose="device-approval", subject_id=request_id, epoch=1)
        == bundle_key
    )
    assert (await new.delete(url)).status_code == 204
    assert (await new.get(url)).status_code == 404


async def test_each_step_once_in_order_by_the_right_device(sign_in: SignIn) -> None:
    trusted, new, user_id = await two_devices(sign_in)
    third, _ = await sign_in((await trusted.get("/v1/me")).json()["email"])
    public = public_key_of(os.urandom(32))
    request_id = str(uuid.uuid7())
    body = {"id": request_id, "commitment": b64(commitment(user_id, request_id, public))}
    assert (await new.post("/v1/me/device-approvals", json=body)).status_code == 201
    taken = await new.post("/v1/me/device-approvals", json=body)
    assert (taken.status_code, problem_type(taken)) == (409, "id-taken")
    url = f"/v1/me/device-approvals/{request_id}"
    nonce = {"nonce": b64(os.urandom(32))}
    reveal = {"publicKey": b64(public)}
    wrapped = {"wrapped": b64(os.urandom(80))}

    def state(response: httpx2.Response) -> tuple[int, str]:
        return response.status_code, problem_type(response)

    assert state(await new.post(f"{url}/reveal", json=reveal)) == (409, "approval-state")
    assert state(await new.post(f"{url}/nonce", json=nonce)) == (409, "approval-state")
    assert state(await trusted.post(f"{url}/approve", json=wrapped)) == (409, "approval-state")
    assert (await trusted.post(f"{url}/nonce", json=nonce)).status_code == 200
    assert state(await third.post(f"{url}/nonce", json=nonce)) == (409, "approval-state")
    assert state(await trusted.post(f"{url}/reveal", json=reveal)) == (409, "approval-state")
    other_key = {"publicKey": b64(public_key_of(os.urandom(32)))}
    assert state(await new.post(f"{url}/reveal", json=other_key)) == (422, "commitment-mismatch")
    assert (await new.post(f"{url}/reveal", json=reveal)).status_code == 200
    assert state(await new.post(f"{url}/reveal", json=reveal)) == (409, "approval-state")
    assert state(await third.post(f"{url}/approve", json=wrapped)) == (409, "approval-state")
    assert (await trusted.post(f"{url}/approve", json=wrapped)).status_code == 200
    assert state(await trusted.post(f"{url}/approve", json=wrapped)) == (409, "approval-state")


async def test_approvals_stay_within_the_account_and_expire(
    sign_in: SignIn, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    trusted, new, _ = await two_devices(sign_in)
    stranger, _ = await sign_in()
    request_id = str(uuid.uuid7())
    created = await new.post(
        "/v1/me/device-approvals",
        json={"id": request_id, "commitment": b64(os.urandom(32))},
    )
    code = created.json()["code"]
    url = f"/v1/me/device-approvals/{request_id}"
    assert (await stranger.get(url)).status_code == 404
    lookup = await stranger.post("/v1/me/device-approvals/lookup", json={"code": code})
    assert lookup.status_code == 404
    assert (
        await stranger.post(f"{url}/nonce", json={"nonce": b64(os.urandom(32))})
    ).status_code == 404
    await stranger.delete(url)
    assert (await trusted.get(url)).status_code == 200

    async with sessionmaker() as db:
        await db.execute(
            update(DeviceApproval)
            .where(DeviceApproval.id == uuid.UUID(request_id))
            .values(expires_at=DeviceApproval.created_at - timedelta(seconds=1))
        )
        await db.commit()
    assert (await trusted.get(url)).status_code == 404
    expired = await trusted.post("/v1/me/device-approvals/lookup", json={"code": code})
    assert expired.status_code == 404


async def test_approvals_need_keys_and_are_limited(sign_in: SignIn) -> None:
    http, _ = await sign_in()
    body = {"id": str(uuid.uuid7()), "commitment": b64(os.urandom(32))}
    none = await http.post("/v1/me/device-approvals", json=body)
    assert (none.status_code, problem_type(none)) == (404, "keys-not-set")
    assert (await http.put("/v1/me/keys", json=keys())).status_code == 200
    for _ in range(5):
        body = {"id": str(uuid.uuid7()), "commitment": b64(os.urandom(32))}
        assert (await http.post("/v1/me/device-approvals", json=body)).status_code == 201
    body = {"id": str(uuid.uuid7()), "commitment": b64(os.urandom(32))}
    many = await http.post("/v1/me/device-approvals", json=body)
    assert (many.status_code, problem_type(many)) == (429, "too-many-approvals")


async def test_starting_over_drops_pending_approvals(sign_in: SignIn) -> None:
    trusted, new, _ = await two_devices(sign_in)
    request_id = str(uuid.uuid7())
    body = {"id": request_id, "commitment": b64(os.urandom(32))}
    assert (await new.post("/v1/me/device-approvals", json=body)).status_code == 201
    stored = (await new.get("/v1/me/keys")).json()
    fresh = identity_keys(Identity())
    started = await new.post(
        "/v1/me/keys/start-over", json={**fresh, "previous": stored["updatedAt"]}
    )
    assert started.status_code == 200, started.text
    assert (await trusted.get(f"/v1/me/device-approvals/{request_id}")).status_code == 404


def test_codes_normalize() -> None:
    assert normalize_code(" abcd-efgh ") == "ABCDEFGH"
    assert normalize_code("o1l0-i") == "01101"
