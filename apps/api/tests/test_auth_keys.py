import base64
import hashlib
import os
import uuid
from typing import Any

import httpx2
import pytest
from conftest import SignIn


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def keys(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "x25519": b64(os.urandom(32)),
        "ed25519": b64(os.urandom(32)),
        "bundle": b64(os.urandom(120)),
        "slots": [
            {"id": str(uuid.uuid7()), "kind": "recovery", "wrapped": b64(os.urandom(72))},
            {"id": str(uuid.uuid7()), "kind": "device", "wrapped": b64(os.urandom(61))},
            {
                "id": str(uuid.uuid7()),
                "kind": "passkey-prf",
                "wrapped": b64(os.urandom(72)),
                "credentialId": b64(os.urandom(16)),
            },
        ],
    }
    body.update(overrides)
    return body


def problem_type(response: httpx2.Response) -> str:
    slug: str = response.json()["type"]
    return slug.removeprefix("urn:ygg:problem:")


async def test_bundle_round_trips(sign_in: SignIn) -> None:
    http, _ = await sign_in()
    assert problem_type(await http.get("/v1/me/keys")) == "keys-not-set"
    sent = keys()

    stored = await http.put("/v1/me/keys", json=sent)

    assert stored.status_code == 200, stored.text
    fetched = (await http.get("/v1/me/keys")).json()
    assert fetched["keyGeneration"] == 1
    assert {k: fetched[k] for k in ("x25519", "ed25519", "bundle")} == {
        k: sent[k] for k in ("x25519", "ed25519", "bundle")
    }
    assert sorted(fetched["slots"], key=lambda s: s["id"]) == sorted(
        [{"credentialId": None, **slot} for slot in sent["slots"]], key=lambda s: s["id"]
    )
    me = (await http.get("/v1/me")).json()
    assert me["hasKeys"] is True
    assert me["keyGeneration"] == 1


async def test_slots_change_but_the_identity_does_not(sign_in: SignIn) -> None:
    http, _ = await sign_in()
    first = keys()
    await http.put("/v1/me/keys", json=first)

    fewer = await http.put("/v1/me/keys", json={**first, "slots": first["slots"][:1]})
    assert fewer.status_code == 200
    assert fewer.json()["keyGeneration"] == 1
    assert len((await http.get("/v1/me/keys")).json()["slots"]) == 1

    other = await http.put("/v1/me/keys", json=keys())
    assert other.status_code == 409
    assert problem_type(other) == "identity-exists"
    assert (await http.get("/v1/me/keys")).json()["x25519"] == first["x25519"]


async def test_concurrent_slot_changes_do_not_overwrite_each_other(sign_in: SignIn) -> None:
    http, _ = await sign_in()
    first = keys()
    created = await http.put("/v1/me/keys", json=first)
    assert created.status_code == 200, created.text
    seen = created.json()["updatedAt"]
    # Two tabs start from the same keys; the first to save wins.
    one = await http.put(
        "/v1/me/keys", json={**first, "slots": first["slots"][:1], "previous": seen}
    )
    assert one.status_code == 200, one.text
    other = await http.put("/v1/me/keys", json={**first, "previous": seen})
    assert other.status_code == 409
    assert problem_type(other) == "keys-changed"
    assert len((await http.get("/v1/me/keys")).json()["slots"]) == 1
    # Started again from the latest keys, it goes through.
    latest = (await http.get("/v1/me/keys")).json()["updatedAt"]
    again = await http.put("/v1/me/keys", json={**first, "previous": latest})
    assert again.status_code == 200, again.text


async def test_public_keys_without_the_bundle(sign_in: SignIn) -> None:
    owner, body = await sign_in()
    user_id = body["user"]["id"]
    assert (await owner.get(f"/v1/users/{user_id}/public-keys")).status_code == 404
    sent = keys()
    await owner.put("/v1/me/keys", json=sent)

    # Co-members and invitees read them too (test_requests_users.py); here, the owner.
    public = (await owner.get(f"/v1/users/{user_id}/public-keys")).json()

    raw = base64.b64decode(sent["x25519"]) + base64.b64decode(sent["ed25519"])
    assert public == {
        "userId": user_id,
        "x25519": sent["x25519"],
        "ed25519": sent["ed25519"],
        "fingerprint": hashlib.sha256(raw).hexdigest(),
        "keyGeneration": 1,
    }
    assert (await owner.get(f"/v1/users/{uuid.uuid7()}/public-keys")).status_code == 404


@pytest.mark.parametrize(
    ("change", "pointer"),
    [
        ({"x25519": b64(bytes(31))}, "/body/x25519"),
        ({"ed25519": "not base64!"}, "/body/ed25519"),
        ({"slots": []}, "/body/slots"),
        ({"slots": [{"id": str(uuid.uuid4()), "kind": "device", "wrapped": "AA=="}]}, "/body"),
        ({"slots": [{"id": str(uuid.uuid7()), "kind": "passkey-prf", "wrapped": "AA=="}]}, "/body"),
        ({"slots": [{"id": str(uuid.uuid7()), "kind": "magic", "wrapped": "AA=="}]}, "/body"),
    ],
)
async def test_malformed_keys_are_rejected(
    sign_in: SignIn, change: dict[str, Any], pointer: str
) -> None:
    http, _ = await sign_in()
    response = await http.put("/v1/me/keys", json=keys(**change))
    assert response.status_code == 422
    assert response.json()["errors"][0]["pointer"].startswith(pointer)


async def test_duplicate_slot_ids_are_rejected(sign_in: SignIn) -> None:
    http, _ = await sign_in()
    slot = {"id": str(uuid.uuid7()), "kind": "device", "wrapped": "AA=="}
    assert (await http.put("/v1/me/keys", json=keys(slots=[slot, slot]))).status_code == 422


async def test_keys_need_a_session(client: httpx2.AsyncClient) -> None:
    assert (await client.get("/v1/me/keys")).status_code == 401
    assert (await client.put("/v1/me/keys", json=keys())).status_code == 401
    assert (await client.get(f"/v1/users/{uuid.uuid7()}/public-keys")).status_code == 401
