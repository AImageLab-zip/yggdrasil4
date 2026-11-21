"""The hash-chained audit log: chains, verification, tampering, concurrent appends."""

import asyncio
import base64
import itertools
import os
import uuid

import httpx2
import pytest
from conftest import NewProject
from signing import b64
from sqlalchemy import delete, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import Lab, lab  # noqa: F401
from test_data import (
    _bucket_configured,  # noqa: F401 (a session fixture)
    data,  # noqa: F401 (a fixture)
)

from ygg_api import audit
from ygg_api.audit import AuditEvent, verify_chain
from ygg_api.schema import EncryptedText


async def append_events(
    sessionmaker: async_sessionmaker[AsyncSession], project_id: uuid.UUID | None, count: int
) -> None:
    for index in range(count):
        async with sessionmaker() as db:
            await audit.append(
                db,
                f"test.event-{index}",
                actor_id=uuid.uuid7(),
                object_id=uuid.uuid7() if index % 2 else None,
                project_id=project_id,
                instance=project_id is None,
            )
            await db.commit()


async def check(
    sessionmaker: async_sessionmaker[AsyncSession], project_id: uuid.UUID | None
) -> audit.ChainCheck:
    async with sessionmaker() as db:
        return await verify_chain(db, project_id)


async def test_chains_verify(
    new_project: NewProject,
    superadmin: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    setup = await new_project(site=False)
    reason = EncryptedText(enc=b"\x02" * 40, id=uuid.uuid7(), epoch=1)
    async with sessionmaker() as db:
        await audit.append(
            db, "test.reasoned", actor_id=setup.admin_id, project_id=setup.id, reason=reason
        )
        await db.commit()
    await append_events(sessionmaker, setup.id, 3)
    await append_events(sessionmaker, None, 3)

    project_check = await check(sessionmaker, setup.id)
    assert project_check.valid and project_check.events == 6  # create, genesis, reasoned, 3
    instance_check = await check(sessionmaker, None)
    assert instance_check.valid and instance_check.events == 4  # create, 3

    events = (await setup.admin.get(f"{setup.url}/audit")).json()
    assert [e["seq"] for e in events] == [1, 2, 3, 4, 5, 6]
    assert events[0]["prevHash"] == base64.b64encode(bytes(32)).decode()
    assert all(b["prevHash"] == a["hash"] for a, b in itertools.pairwise(events))
    assert events[2]["reason"] == reason.model_dump(mode="json")
    page = (await setup.admin.get(f"{setup.url}/audit?after=4&limit=1")).json()
    assert [e["seq"] for e in page] == [5]

    instance = (await superadmin.get("/v1/admin/audit")).json()
    assert instance[0]["action"] == "project.create"
    assert instance[0]["objectId"] == str(setup.id)
    assert (await setup.admin.get("/v1/admin/audit")).status_code == 403

    # Superadmins narrow a chain on the server: actions, actor, object, time.
    url = f"/v1/admin/projects/{setup.id}/audit"
    narrowed = (
        await superadmin.get(url, params={"action": ["project.create", "project.genesis"]})
    ).json()
    assert [e["action"] for e in narrowed] == ["project.create", "project.genesis"]
    by_actor = (await superadmin.get(url, params={"actor": str(setup.admin_id)})).json()
    assert by_actor and all(e["actorId"] == str(setup.admin_id) for e in by_actor)
    by_object = (await superadmin.get(url, params={"object": events[4]["objectId"]})).json()
    assert [e["seq"] for e in by_object] == [5]
    after = events[3]["occurredAt"]
    later = (await superadmin.get(url, params={"since": after, "order": "desc"})).json()
    assert [e["seq"] for e in later] == [6, 5, 4]
    earlier = (await superadmin.get(url, params={"until": after})).json()
    assert [e["seq"] for e in earlier] == [1, 2, 3]
    newest = await superadmin.get(url, params={"since": after, "order": "desc", "before": 6})
    assert [e["seq"] for e in newest.json()] == [5, 4]
    assert (await superadmin.get(url, params={"action": "no.such"})).json() == []
    assert (await superadmin.get(url, params={"action": "No such"})).status_code == 422
    assert (await superadmin.get(url, params={"since": "2026-01-01T00:00:00"})).status_code == 422


@pytest.mark.parametrize(
    "tamper",
    [
        {"action": "test.other"},
        {"actor_id": uuid.UUID(int=1)},
        {"object_id": uuid.UUID(int=2)},
        {"occurred_at": text("occurred_at + interval '1 microsecond'")},
        {"reason": {"enc": "AAAA", "id": str(uuid.uuid7()), "epoch": 1}},
        {"prev_hash": bytes(32)},
        {"hash": bytes(32)},
    ],
    ids=lambda t: next(iter(t)),
)
async def test_tampering_is_detected(
    new_project: NewProject,
    sessionmaker: async_sessionmaker[AsyncSession],
    tamper: dict[str, object],
) -> None:
    setup = await new_project()
    await append_events(sessionmaker, setup.id, 3)
    async with sessionmaker() as db:
        await db.execute(
            update(AuditEvent)
            .where(AuditEvent.project_id == setup.id, AuditEvent.seq == 3)
            .values(**tamper)
        )
        await db.commit()
    assert await check(sessionmaker, setup.id) == audit.ChainCheck(events=2, broken_at=3)


async def test_deleted_and_reordered_events_are_detected(
    new_project: NewProject, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    setup = await new_project()
    await append_events(sessionmaker, setup.id, 3)
    async with sessionmaker() as db:
        await db.execute(
            delete(AuditEvent).where(AuditEvent.project_id == setup.id, AuditEvent.seq == 4)
        )
        await db.commit()
    assert (await check(sessionmaker, setup.id)).broken_at == 4
    async with sessionmaker() as db:
        # Renumber the tail to close the gap: the links still break.
        await db.execute(
            update(AuditEvent)
            .where(AuditEvent.project_id == setup.id, AuditEvent.seq == 5)
            .values(seq=4)
        )
        await db.commit()
    assert (await check(sessionmaker, setup.id)).broken_at == 4


async def test_concurrent_appends_serialize(sessionmaker: async_sessionmaker[AsyncSession]) -> None:
    async def one(index: int) -> None:
        async with sessionmaker() as db:
            await audit.append(db, f"test.concurrent-{index}", actor_id=None, instance=True)
            await asyncio.sleep(0.01)  # Hold the lock while others wait.
            await db.commit()

    await asyncio.gather(*(one(i) for i in range(8)))
    result = await check(sessionmaker, None)
    assert result.valid and result.events == 8


async def test_append_needs_a_chain(sessionmaker: async_sessionmaker[AsyncSession]) -> None:
    async with sessionmaker() as db:
        with pytest.raises(ValueError, match="chain"):
            await audit.append(db, "test.nowhere", actor_id=None)
        reason = EncryptedText(enc=b"x", id=uuid.uuid7(), epoch=1)
        with pytest.raises(ValueError, match="reason"):
            await audit.append(db, "test.reason", actor_id=None, instance=True, reason=reason)


async def test_only_admins_read_the_chain(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    """Review finding M10 gave a site-scoped member other sites' review reasons; since SEC-15
    no member but an admin reads the chain."""
    theirs, mine = await lab.tree(site=0), await lab.tree(site=1)
    hidden_asset = await lab.asset(theirs.series[0])
    finding = await lab.annotate(
        lab.annotator.http, "finding", "series", theirs.series[0], status="submitted"
    )
    # A verdict with its reason, as reviews recorded them before correction replaced review.
    reason = {"enc": b64(os.urandom(48)), "id": str(uuid.uuid7()), "epoch": 1}
    async with sessionmaker() as db:
        await audit.append(
            db,
            audit.AuditAction.ANNOTATION_REJECT,
            actor_id=lab.third.id,
            object_id=uuid.UUID(finding["id"]),
            project_id=lab.data.ring.setup.id,
            reason=EncryptedText.model_validate(reason),
            site_id=uuid.UUID(lab.data.sites[0]),
        )
        await db.commit()
    await lab.annotate(lab.scoped.http, "finding", "series", mine.series[0])
    hidden = {
        theirs.patient,
        *theirs.studies,
        *theirs.series,
        hidden_asset,
        finding["id"],
    }

    everything = (await lab.admin.get(f"{lab.url}/audit")).json()
    assert {event["objectId"] for event in everything} >= hidden
    assert [event["reason"] for event in everything if event["reason"]] == [reason]

    # Who did what and when is for admins only (owner decision on audit SEC-15): a member,
    # site-scoped or not, is refused.
    for member in (lab.scoped.http, lab.annotator.http):
        refused = await member.get(f"{lab.url}/audit")
        assert refused.status_code == 403, refused.text

    # Every event about a site's object names its site; the others none.
    async with sessionmaker() as db:
        stored = list(
            await db.scalars(
                select(AuditEvent).where(AuditEvent.project_id == lab.data.ring.setup.id)
            )
        )
    sites = {str(event.object_id): event.site_id for event in stored}
    assert {sites[object_id] for object_id in hidden} == {uuid.UUID(lab.data.sites[0])}
    assert all(
        (event.action in audit.SITE_ACTIONS) == (event.site_id is not None) for event in stored
    )
