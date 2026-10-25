"""Annotation sessions (spec §6, §12): start, heartbeat, end, idle close, and the masks of
intermediate revisions deleted when a session ends."""

import uuid
from datetime import timedelta
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import Lab, lab  # noqa: F401
from test_data import (
    _bucket_configured,  # noqa: F401 (a session fixture)
    data,  # noqa: F401 (a fixture)
)
from test_projects import problem_type

from ygg_api.annotations import sessions
from ygg_api.annotations.models import AnnotationSession
from ygg_api.audit import AuditEvent
from ygg_api.data.models import Asset
from ygg_api.snapshots.models import Snapshot, SnapshotEntry


def _sessions(setup: Lab) -> str:
    return f"{setup.url}/annotation-sessions"


async def _start(setup: Lab, http: Any) -> str:
    session = str(uuid.uuid7())
    started = await http.post(_sessions(setup), json={"id": session})
    assert started.status_code == 201, started.text
    return session


async def _deleted(
    sessionmaker: async_sessionmaker[AsyncSession], assets: list[str]
) -> dict[str, bool]:
    async with sessionmaker() as db:
        rows = await db.execute(
            select(Asset.id, Asset.deleted_at).where(Asset.id.in_([uuid.UUID(a) for a in assets]))
        )
        return {str(asset_id): deleted is not None for asset_id, deleted in rows.all()}


async def test_start_heartbeat_end(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    http, other = lab.annotator.http, lab.other.http
    session = await _start(lab, http)
    again = await http.post(_sessions(lab), json={"id": session})
    assert again.status_code == 200, again.text
    taken = await other.post(_sessions(lab), json={"id": session})
    assert (taken.status_code, problem_type(taken)) == (409, "id-taken")

    # The active time only grows, never past the time since the start.
    beat = await http.post(f"{_sessions(lab)}/{session}/heartbeat", json={"activeSeconds": 10**6})
    assert beat.status_code == 200, beat.text
    assert beat.json()["activeSeconds"] < 60
    async with sessionmaker() as db:
        await db.execute(
            update(AnnotationSession)
            .where(AnnotationSession.id == uuid.UUID(session))
            .values(started_at=AnnotationSession.started_at - timedelta(minutes=5))
        )
        await db.commit()
    beat = await http.post(f"{_sessions(lab)}/{session}/heartbeat", json={"activeSeconds": 120})
    assert beat.json()["activeSeconds"] == 120
    beat = await http.post(f"{_sessions(lab)}/{session}/heartbeat", json={"activeSeconds": 30})
    assert beat.json()["activeSeconds"] == 120

    # Only its member sees it.
    foreign = await other.post(f"{_sessions(lab)}/{session}/heartbeat", json={})
    assert (foreign.status_code, problem_type(foreign)) == (404, "not-found")
    assert (await other.post(f"{_sessions(lab)}/{session}/end", json={})).status_code == 404

    ended = await http.post(f"{_sessions(lab)}/{session}/end", json={"activeSeconds": 200})
    assert ended.status_code == 200, ended.text
    assert ended.json()["endedAt"] is not None
    assert ended.json()["activeSeconds"] == 200
    retried = await http.post(f"{_sessions(lab)}/{session}/end", json={})
    assert retried.json() == ended.json()
    late = await http.post(f"{_sessions(lab)}/{session}/heartbeat", json={})
    assert (late.status_code, problem_type(late)) == (409, "session-ended")

    async with sessionmaker() as db:
        actions = list(
            await db.scalars(
                select(AuditEvent.action)
                .where(AuditEvent.object_id == uuid.UUID(session))
                .order_by(AuditEvent.seq)
            )
        )
    assert actions == ["annotation-session.start", "annotation-session.end"]


async def test_ending_deletes_intermediate_masks(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    tree, elsewhere = await lab.tree(), await lab.tree()
    series = tree.series[0]
    http = lab.annotator.http

    async def mask(on: str = series) -> str:
        return await lab.asset(on, role="derived", http=http)

    before = await mask()
    labelmap = await lab.annotate(http, "mask", "series", series, assets=[before])
    session = await _start(lab, http)

    # Someone else's session is refused.
    foreign = await _start(lab, lab.other.http)
    refused = await lab.revise(http, labelmap, assets=[await mask()], session=foreign)
    assert (refused.status_code, problem_type(refused)) == (422, "invalid-session")

    saves = [await mask() for _ in range(3)]
    current = labelmap
    for asset in [*saves, final := await mask()]:
        response = await lab.revise(http, current, assets=[asset], session=session)
        assert response.status_code == 201, response.text
        current = response.json()
    assert current["session"] == session
    # Another annotation's only revision of the session is its final state.
    single = await mask(elsewhere.series[0])
    body = lab.body("mask", "series", elsewhere.series[0], assets=[single], session=session)
    created = await lab.post(http, body)
    assert created.status_code == 201, created.text

    ended = await http.post(f"{_sessions(lab)}/{session}/end", json={})
    assert ended.json()["items"] == 2
    assert await _deleted(sessionmaker, [before, *saves, final, single]) == {
        before: False,
        **dict.fromkeys(saves, True),
        final: False,
        single: False,
    }

    # A late save, sent while leaving, still names it: the mask it replaces goes too.
    late_mask = await mask()
    late = await lab.revise(http, current, assets=[late_mask], session=session)
    assert late.status_code == 201, late.text
    assert await _deleted(sessionmaker, [final, late_mask]) == {final: True, late_mask: False}

    # Revisions keep their session, and name masks that are gone.
    revisions = (await http.get(f"{lab.url}/annotations/{labelmap['id']}/revisions")).json()
    assert [revision.get("session") for revision in revisions] == [None] + [session] * 5


async def test_masks_kept_elsewhere_stay(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    """A mask a revision outside the session names stays, and so does one a snapshot holds."""
    series = (await lab.tree()).series[0]
    http = lab.annotator.http
    masks = [await lab.asset(series, role="derived", http=http) for _ in range(4)]
    session = await _start(lab, http)
    body = lab.body("mask", "series", series, assets=[masks[0]], session=session)
    created = await lab.post(http, body)
    assert created.status_code == 201, created.text
    current = created.json()
    for asset in masks[1:]:
        response = await lab.revise(http, current, assets=[asset], session=session)
        assert response.status_code == 201, response.text
        current = response.json()
    # Outside the session, another reader's revision names the first mask.
    await lab.annotate(lab.other.http, "mask", "series", series, assets=[masks[0]])
    # A snapshot holds its second revision.
    project_id = uuid.UUID(lab.url.rstrip("/").split("/")[-1])
    async with sessionmaker() as db:
        snapshot = Snapshot(
            project_id=project_id,
            created_by=lab.annotator.id,
            manifest_version=2,
            consensus=False,
            notes={},
        )
        db.add(snapshot)
        await db.flush()
        db.add(
            SnapshotEntry(
                snapshot_id=snapshot.id,
                object_id=uuid.UUID(current["id"]),
                kind="annotation",
                revision=2,
                status="draft",
            )
        )
        await db.commit()
    ended = await http.post(f"{_sessions(lab)}/{session}/end", json={})
    assert ended.status_code == 200, ended.text
    assert await _deleted(sessionmaker, masks) == {
        masks[0]: False,
        masks[1]: False,
        masks[2]: True,
        masks[3]: False,
    }


async def test_idle_sessions_end_at_their_last_heartbeat(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    http = lab.annotator.http
    idle, alive = await _start(lab, http), await _start(lab, http)
    async with sessionmaker() as db:
        await db.execute(
            update(AnnotationSession)
            .where(AnnotationSession.id == uuid.UUID(idle))
            .values(
                started_at=AnnotationSession.started_at - timedelta(hours=1),
                last_seen_at=AnnotationSession.last_seen_at - timedelta(minutes=31),
            )
        )
        await db.commit()
    async with sessionmaker() as db:
        assert await sessions.close_idle(db) == 1
    async with sessionmaker() as db:
        rows = {
            str(row.id): row
            for row in await db.scalars(
                select(AnnotationSession).where(
                    AnnotationSession.id.in_([uuid.UUID(idle), uuid.UUID(alive)])
                )
            )
        }
    assert rows[idle].ended_at == rows[idle].last_seen_at
    assert rows[alive].ended_at is None
    late = await http.post(f"{_sessions(lab)}/{idle}/heartbeat", json={})
    assert (late.status_code, problem_type(late)) == (409, "session-ended")


async def _end(setup: Lab, http: Any, session: str) -> None:
    ended = await http.post(f"{_sessions(setup)}/{session}/end", json={})
    assert ended.status_code == 200, ended.text


async def test_an_items_history(lab: Lab) -> None:  # noqa: F811
    tree, elsewhere = await lab.tree(), await lab.tree()
    series = tree.series[0]
    http, other = lab.annotator.http, lab.other.http
    current = await lab.annotate(http, "mask", "series", series)
    first = await _start(lab, http)
    for _ in range(2):
        response = await lab.revise(http, current, session=first)
        assert response.status_code == 201, response.text
        current = response.json()
    await _end(lab, http, first)
    second = await _start(lab, http)
    response = await lab.revise(http, current, session=second)
    assert response.status_code == 201, response.text
    # Another item's annotation, in the same session, is not this item's history.
    await lab.annotate(http, "mask", "series", elsewhere.series[0], session=second)
    # Another reader's session.
    theirs = await _start(lab, other)
    await lab.annotate(other, "mask", "series", series, session=theirs)

    item = {"patientId": tree.patient, "studyId": tree.studies[0], "seriesId": series}
    listed = await http.get(_sessions(lab), params=item)
    assert listed.status_code == 200, listed.text
    history = listed.json()
    assert [entry["id"] for entry in history] == [second, first]
    assert history[0]["endedAt"] is None
    assert history[1]["changes"] == [
        {
            "annotationId": current["id"],
            "task": "mask",
            "targetKind": "series",
            "targetId": series,
            "first": 2,
            "last": 3,
            "current": 4,
            "standing": "superseded",
        }
    ]
    assert [change["first"] for change in history[0]["changes"]] == [4]
    # Without the series, the series' annotations are not on the item.
    patient_only = await http.get(_sessions(lab), params={"patientId": tree.patient})
    assert patient_only.json() == []
    # Admins see every member's sessions.
    everyone = (await lab.admin.get(_sessions(lab), params=item)).json()
    assert {entry["id"] for entry in everyone} == {first, second, theirs}


async def test_deleting_a_session(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    tree = await lab.tree()
    series = tree.series[0]
    http = lab.annotator.http

    async def mask() -> str:
        return await lab.asset(series, role="derived", http=http)

    before = await mask()
    current = await lab.annotate(http, "mask", "series", series, assets=[before])
    session = await _start(lab, http)
    refused = await http.post(f"{_sessions(lab)}/{session}/discard")
    assert (refused.status_code, problem_type(refused)) == (409, "session-open")
    saves = [await mask(), await mask()]
    for asset in saves:
        response = await lab.revise(http, current, assets=[asset], session=session)
        assert response.status_code == 201, response.text
        current = response.json()
    # A shape the session created.
    elsewhere = (await lab.tree()).series[0]
    created_mask = await lab.asset(elsewhere, role="derived", http=http)
    created = await lab.annotate(
        http, "mask", "series", elsewhere, assets=[created_mask], session=session
    )
    await _end(lab, http, session)
    assert (await lab.other.http.post(f"{_sessions(lab)}/{session}/discard")).status_code == 404

    # A later session revised the annotation: that one goes first.
    later = await _start(lab, http)
    response = await lab.revise(http, current, assets=[saves[1]], session=later)
    assert response.status_code == 201, response.text
    current = response.json()
    await _end(lab, http, later)
    superseded = await http.post(f"{_sessions(lab)}/{session}/discard")
    assert (superseded.status_code, problem_type(superseded)) == (409, "session-superseded")
    flagged = await http.post(f"{_sessions(lab)}/{later}/discard")
    assert flagged.status_code == 200, flagged.text
    assert flagged.json()["remaining"] == [{"annotationId": current["id"], "before": 3}]
    # Only a discarded session of one's own is reverted.
    wrong = await lab.revise(http, current, assets=[saves[1]], reverts=session)
    assert (wrong.status_code, problem_type(wrong)) == (422, "invalid-session")
    # Revert: the state before it (the client seals it again), outside any session.
    response = await lab.revise(http, current, assets=[saves[1]], reverts=later)
    assert response.status_code == 201, response.text
    current = response.json()
    assert current["reverts"] == later
    done = await http.post(f"{_sessions(lab)}/{later}/discard")
    assert done.json()["remaining"] == []
    # The revert names the same mask: it stays.
    assert await _deleted(sessionmaker, [saves[1]]) == {saves[1]: False}

    # Then the session before it: the deleted session's work and its revert do not stand in
    # the way.
    flagged = await http.post(f"{_sessions(lab)}/{session}/discard")
    assert flagged.status_code == 200, flagged.text
    assert flagged.json()["discardedAt"] is not None
    assert flagged.json()["remaining"] == sorted(
        [
            {"annotationId": current["id"], "before": 1},
            {"annotationId": created["id"], "before": None},
        ],
        key=lambda entry: str(entry["annotationId"]),
    )
    # Nothing is deleted while an annotation is still at its state from the session.
    assert await _deleted(sessionmaker, [created_mask]) == {created_mask: False}
    response = await lab.revise(http, current, assets=[before], reverts=session)
    assert response.status_code == 201, response.text
    current = response.json()
    again = await http.post(f"{_sessions(lab)}/{session}/discard")
    assert again.json()["remaining"] == [{"annotationId": created["id"], "before": None}]
    gone = await http.delete(f"{lab.url}/annotations/{created['id']}")
    assert gone.status_code == 204, gone.text
    done = await http.post(f"{_sessions(lab)}/{session}/discard")
    assert done.json()["remaining"] == []
    assert await _deleted(sessionmaker, [before, *saves, created_mask]) == {
        before: False,
        saves[0]: True,  # Its intermediate state, gone when it ended.
        saves[1]: False,  # The later session's revert still names it.
        created_mask: True,
    }
    history = (
        await http.get(
            _sessions(lab),
            params={"patientId": tree.patient, "studyId": tree.studies[0], "seriesId": series},
        )
    ).json()
    assert [(entry["id"], entry["discardedAt"] is not None) for entry in history] == [
        (later, True),
        (session, True),
    ]
    assert [change["standing"] for change in history[1]["changes"]] == ["reverted"]
    # No revision names a discarded session.
    late = await lab.revise(http, current, session=session)
    assert (late.status_code, problem_type(late)) == (409, "session-discarded")
    async with sessionmaker() as db:
        actions = list(
            await db.scalars(
                select(AuditEvent.action)
                .where(AuditEvent.object_id == uuid.UUID(session))
                .order_by(AuditEvent.seq)
            )
        )
    assert actions[-1] == "annotation-session.discard"
    assert actions.count("annotation-session.discard") == 1
