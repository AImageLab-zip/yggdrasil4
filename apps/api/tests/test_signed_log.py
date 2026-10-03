"""The signed log: genesis by the creator, compare-and-swap, structural checks, reading."""

import base64
import uuid

from conftest import NewProject, SignIn, give_identity
from signing import Identity, Log, b64
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_authz import add_member
from test_projects import problem_type


async def test_genesis_roots_the_log(new_project: NewProject) -> None:
    setup = await new_project(genesis=False)
    url = f"{setup.url}/genesis"

    def genesis(identity: Identity, log: Log | None = None) -> dict[str, str]:
        return (log or Log(setup.id)).sign(
            identity,
            setup.admin_id,
            "genesis",
            x25519=identity.x25519,
            ed25519=identity.ed25519,
        )

    # The keys must be the account's own.
    stranger = Identity()
    response = await setup.admin.post(url, json=genesis(stranger))
    assert response.status_code == 422 and problem_type(response) == "record-rejected"
    # The signature must verify.
    tampered = genesis(setup.identity)
    tampered["signature"] = b64(bytes(64))
    response = await setup.admin.post(url, json=tampered)
    assert response.status_code == 422 and problem_type(response) == "record-signature"
    # Malformed bytes and other projects' records are refused.
    malformed = {**genesis(setup.identity), "record": b64(b"YGG1-REC")}
    response = await setup.admin.post(url, json=malformed)
    assert response.status_code == 422 and problem_type(response) == "record-malformed"
    elsewhere = Log(uuid.uuid7()).sign(
        setup.identity,
        setup.admin_id,
        "genesis",
        x25519=setup.identity.x25519,
        ed25519=setup.identity.ed25519,
    )
    assert (await setup.admin.post(url, json=elsewhere)).status_code == 422

    created = await setup.admin.post(url, json=genesis(setup.identity, setup.log))
    assert created.status_code == 201
    assert created.json()["seq"] == 1 and created.json()["type"] == "genesis"
    again = await setup.admin.post(url, json=genesis(setup.identity))
    assert again.status_code == 409 and problem_type(again) == "log-conflict"

    log = (await setup.admin.get(f"{setup.url}/log")).json()
    assert len(log) == 1
    assert base64.b64decode(log[0]["record"])[:8] == b"YGG1-REC"
    assert log[0]["signer"] == str(setup.admin_id)


async def test_only_the_creator_signs_genesis(
    new_project: NewProject, sign_in: SignIn, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    setup = await new_project(genesis=False)
    other = await add_member(sessionmaker, setup.id, "admin")
    identity = await give_identity(sessionmaker, other.id)
    http, _ = await sign_in(other.email)
    record = Log(setup.id).sign(
        identity, other.id, "genesis", x25519=identity.x25519, ed25519=identity.ed25519
    )
    response = await http.post(f"{setup.url}/genesis", json=record)
    assert response.status_code == 403 and problem_type(response) == "forbidden"
    # Viewers read the log; they do not write it.
    viewer = await add_member(sessionmaker, setup.id, "viewer")
    reader, _ = await sign_in(viewer.email)
    assert (await reader.get(f"{setup.url}/log")).json() == []
    assert (await reader.post(f"{setup.url}/genesis", json=record)).status_code == 403
