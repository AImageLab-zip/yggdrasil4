"""A member's app in a server-encrypted project: it asks for the identity the server holds for them
(`projects.identities`) before it uses the account's own keys."""

import base64

import httpx2
from nacl.public import PrivateKey
from nacl.signing import SigningKey
from signing import Identity, b64
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_members import Keyring, Member

from ygg_api.projects.models import Membership
from yggdrasil_processor.crypto import open_key


async def ask_identity(http: httpx2.AsyncClient, url: str, **body: str) -> httpx2.Response:
    """The request, to a key nobody can open the answer with."""
    recipient = b64(bytes(PrivateKey.generate().public_key))
    return await http.post(f"{url}/identity", json={"recipient": recipient, **body})


async def held_identity(http: httpx2.AsyncClient, url: str, **body: str) -> Identity | None:
    """The identity the server holds for the caller; None where they use their account's keys."""
    recipient = PrivateKey.generate()
    response = await http.post(
        f"{url}/identity", json={"recipient": b64(bytes(recipient.public_key)), **body}
    )
    assert response.status_code == 200, response.text
    answer = response.json()
    if answer is None:
        return None
    project_id = url.rsplit("/", 1)[1]

    def opened(half: str, purpose: str) -> bytes:
        return open_key(
            bytes(recipient),
            base64.b64decode(answer[half]),
            purpose=purpose,
            subject_id=project_id,
            epoch=answer["epoch"],
        )

    return Identity(
        signing=SigningKey(opened("ed25519", "member-signing-key")),
        encryption=PrivateKey(opened("x25519", "member-encryption-key")),
    )


async def before_the_move(
    ring: Keyring, member: Member, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    """The member as the upgrade finds everybody: the log binds their account's own keys
    (``member.identity``), by an admin's record."""
    async with sessionmaker() as db:
        await db.execute(
            update(Membership)
            .where(Membership.project_id == ring.setup.id, Membership.user_id == member.id)
            .values(held_x25519=None, held_ed25519=None)
        )
        await db.commit()
    await ring.resync()
    bound = await ring.admit(member, invitation=False)
    assert bound.status_code == 200, bound.text
    await ring.resync()
