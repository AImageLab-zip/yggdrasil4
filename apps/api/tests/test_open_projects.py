"""Open projects, not end-to-end encrypted (spec §8, specs/ygg1 1.10): the `escrow` record, the
escrow wrap of every epoch, and wraps the server makes from it."""

import base64
import uuid
from typing import Any

from conftest import NewProject, SignIn
from nacl.public import PrivateKey
from signing import Identity, b64, register
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_members import Keyring, Member, audit_actions, new_email, open_wrap, replay, set_keys
from test_projects import problem_type

from ygg_api.projects.models import KeyEpoch, KeyWrap
from ygg_api.settings import Settings
from yggdrasil_processor.crypto import open_key, public_key_of, seal_key


async def escrow_key(ring: Keyring) -> bytes:
    response = await ring.admin.get(f"{ring.url}/escrow-key")
    assert response.status_code == 200, response.text
    return base64.b64decode(response.json()["publicKey"])


async def make_open(ring: Keyring) -> bytes:
    key = await escrow_key(ring)
    record = ring.sign("escrow", x25519=key)
    response = await ring.admin.post(f"{ring.url}/escrow", json=record)
    assert response.status_code == 204, response.text
    return key


async def escrowed(ring: Keyring, key: bytes, *, advance: bool = True) -> dict[str, Any]:
    """The next rotation with the new epoch key sealed to the escrow key, bound to the root."""
    body = ring.rotation(advance=advance)
    epoch = ring.epoch if advance else ring.epoch + 1
    assert ring.setup.log.root is not None
    private = ring.epochs[epoch] if advance else PrivateKey.generate()
    body["escrow"] = b64(
        seal_key(
            key,
            bytes(private),
            purpose="bound-epoch-key",
            subject_id=str(ring.setup.id),
            epoch=epoch,
            root=ring.setup.log.root,
        )
    )
    return body


async def invited(ring: Keyring, sign_in: SignIn, role: str = "annotator") -> Member:
    email = new_email()
    response, invitation_id = await ring.invite(email, role)
    assert response.status_code == 201, response.text
    http, body = await sign_in(email)
    identity = Identity()
    await set_keys(http, identity)
    member = Member(http, uuid.UUID(body["user"]["id"]), email, identity, invitation_id)
    register(http, member.id, identity)
    return member


async def test_an_open_project_escrows_every_epoch(
    new_project: NewProject,
    settings: Settings,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    ring = Keyring(await new_project())
    assert (await ring.project())["open"] is False
    key = await make_open(ring)
    assert settings.open_projects_key is not None
    server = bytes.fromhex(settings.open_projects_key.get_secret_value())
    assert key == public_key_of(server)
    assert (await ring.project())["open"] is True
    assert (await ring.state()).escrow == key
    assert "project.open" in await audit_actions(ring.admin, ring.url)

    # Every epoch carries its key sealed to the escrow key, which the server checks.
    plain = ring.rotation(advance=False)
    response = await ring.admin.post(f"{ring.url}/epochs", json=plain)
    assert response.status_code == 422 and problem_type(response) == "escrow-required"
    await ring.resync()
    wrong = await escrowed(ring, key, advance=False)
    response = await ring.admin.post(f"{ring.url}/epochs", json=wrong)
    assert response.status_code == 422 and problem_type(response) == "escrow-rejected"
    await ring.resync()
    response = await ring.admin.post(f"{ring.url}/epochs", json=await escrowed(ring, key))
    assert response.status_code == 201, response.text

    async with sessionmaker() as db:
        stored = await db.scalar(
            select(KeyEpoch.escrow).where(KeyEpoch.project_id == ring.setup.id)
        )
    assert stored is not None
    opened = open_key(
        server,
        stored,
        purpose="bound-epoch-key",
        subject_id=str(ring.setup.id),
        epoch=1,
        root=ring.setup.log.root,
    )
    assert opened == bytes(ring.epochs[1])

    # Once open, for good: a second escrow record is refused.
    again = ring.sign("escrow", advance=False, x25519=key)
    response = await ring.admin.post(f"{ring.url}/escrow", json=again)
    assert response.status_code == 409 and problem_type(response) == "project-keyed"


async def test_an_end_to_end_project_stays_so(new_project: NewProject) -> None:
    ring = Keyring(await new_project())
    key = await escrow_key(ring)
    # Another key than the server's is refused.
    other = ring.sign("escrow", advance=False, x25519=bytes(PrivateKey.generate().public_key))
    response = await ring.admin.post(f"{ring.url}/escrow", json=other)
    assert response.status_code == 422 and problem_type(response) == "escrow-rejected"
    # An escrow wrap without the record is refused, and the project keys as before.
    response = await ring.admin.post(
        f"{ring.url}/epochs", json=await escrowed(ring, key, advance=False)
    )
    assert response.status_code == 422 and problem_type(response) == "escrow-rejected"
    await ring.resync()
    await ring.rotate()
    # A keyed project can no longer become open.
    late = ring.sign("escrow", advance=False, x25519=key)
    response = await ring.admin.post(f"{ring.url}/escrow", json=late)
    assert response.status_code == 409 and problem_type(response) == "project-keyed"
    assert (await ring.project())["open"] is False
    assert (await ring.state()).escrow is None


async def test_the_server_wraps_the_key_to_members_of_an_open_project(
    new_project: NewProject, sign_in: SignIn, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    ring = Keyring(await new_project())
    key = await make_open(ring)
    response = await ring.admin.post(f"{ring.url}/epochs", json=await escrowed(ring, key))
    assert response.status_code == 201, response.text

    # Admitted without a wrap: the server makes it from the escrow.
    member = await invited(ring, sign_in)
    record = ring.sign(
        "member-key",
        userId=str(member.id),
        invitationId=str(member.invitation_id),
        x25519=member.identity.x25519,
        ed25519=member.identity.ed25519,
    )
    response = await ring.admin.post(f"{ring.url}/members/{member.id}/key", json={"record": record})
    assert response.status_code == 200, response.text
    assert response.json()["state"] == "active"
    ring.recipients[member.id] = member.identity.x25519
    wrap = (await member.http.get(f"{ring.url}/wrap")).json()
    keys = open_wrap(ring.setup.id, member.identity, wrap, await replay(member.http, ring.url))
    assert keys[1].private_key == bytes(ring.epochs[1])

    # A member without a wrap of the current epoch gets one when asking for it.
    async with sessionmaker() as db:
        await db.execute(delete(KeyWrap).where(KeyWrap.recipient_id == member.id))
        await db.commit()
    wrap = (await member.http.get(f"{ring.url}/wrap")).json()
    assert wrap["epoch"] == 1
    keys = open_wrap(ring.setup.id, member.identity, wrap, await replay(member.http, ring.url))
    assert keys[1].private_key == bytes(ring.epochs[1])

    # An admin's rotation still wraps the new key to every member: the server's escrow is in
    # addition to the admins' wraps, never instead of them.
    partial = await escrowed(ring, key, advance=False)
    partial["wraps"] = [w for w in partial["wraps"] if w["recipientId"] != str(member.id)]
    response = await ring.admin.post(f"{ring.url}/epochs", json=partial)
    assert response.status_code == 422 and problem_type(response) == "wrap-recipients"

    # Removing a member still rotates, with the new key escrowed too: without its rotation the
    # removed member's key would keep verifying signatures of the current epoch (YGG1 §6.5).
    removal = ring.sign("removal", advance=False, subjectId=str(member.id))
    response = await ring.admin.post(f"{ring.url}/removals", json={"record": removal})
    assert response.status_code == 422 and problem_type(response) == "rotation-required"
    removal = ring.sign("removal", subjectId=str(member.id))
    del ring.recipients[member.id]
    rotation = await escrowed(ring, key)
    response = await ring.admin.post(
        f"{ring.url}/removals", json={"record": removal, "rotation": rotation}
    )
    assert response.status_code == 200, response.text


async def test_an_end_to_end_project_needs_the_admins_wrap(
    new_project: NewProject, sign_in: SignIn, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    ring = Keyring(await new_project())
    await ring.rotate()
    member = await invited(ring, sign_in)
    record = ring.sign(
        "member-key",
        advance=False,
        userId=str(member.id),
        invitationId=str(member.invitation_id),
        x25519=member.identity.x25519,
        ed25519=member.identity.ed25519,
    )
    response = await ring.admin.post(f"{ring.url}/members/{member.id}/key", json={"record": record})
    assert response.status_code == 422 and problem_type(response) == "wrap-required"
    admitted = await ring.admit(member)
    assert admitted.status_code == 200, admitted.text
    # Without its wrap, the server makes none.
    async with sessionmaker() as db:
        await db.execute(delete(KeyWrap).where(KeyWrap.recipient_id == member.id))
        await db.commit()
    response = await member.http.get(f"{ring.url}/wrap")
    assert response.status_code == 404 and problem_type(response) == "no-wrap"
