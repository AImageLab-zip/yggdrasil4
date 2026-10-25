"""Dataset snapshots: admin-only drafts, entries, the signed statement (YGG1 1.6 §6.4),
the snapshot's annotations at their revisions, exports of a snapshot, the draft sweep and the
retention purge's pin."""

import base64
import os
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from conftest import SignIn
from signing import Identity, b64
from sqlalchemy import update
from test_annotations import lab  # noqa: F401
from test_data import data  # noqa: F401
from test_exports import Bench, bench  # noqa: F401
from test_members import Member
from test_projects import problem_type

from ygg_api.annotations.models import RevisionStatus
from ygg_api.exports.expiry import delete_stale_drafts
from ygg_api.instance.retention import purge_tombstones
from ygg_api.settings import Settings
from ygg_api.snapshots.models import Snapshot
from ygg_api.snapshots.models import SnapshotEntry as StoredEntry
from yggdrasil_processor.crypto import (
    SnapshotEntry,
    SnapshotStatement,
    entries_digest,
    sign_snapshot_statement,
    statement_hash,
)


def notes(snapshot_id: str, epoch: int) -> dict[str, Any]:
    """Sealed name and notes: random bytes, which the server never opens."""
    return {"id": snapshot_id, "epoch": epoch, "enc": b64(os.urandom(60))}


def statement(
    identity: Identity,
    signer: uuid.UUID | str,
    root: bytes,
    draft: dict[str, Any],
    entries: list[dict[str, Any]],
    **over: Any,
) -> dict[str, str]:
    fields = {
        "root": root,
        "snapshot_id": str(draft["id"]),
        "signer": str(signer),
        "manifest_version": draft["manifestVersion"],
        "consensus": draft["consensus"],
        "entries": entries_digest(
            SnapshotEntry(e["kind"], str(e["id"]), e.get("revision") or 0) for e in entries
        ),
        "notes": statement_hash(base64.b64decode(draft["notes"]["enc"])),
    } | over
    signed, signature = sign_snapshot_statement(
        bytes(identity.signing), SnapshotStatement(**fields)
    )
    return {"statement": b64(signed), "signature": b64(signature)}


async def manifest_version(on: Bench) -> int:
    version: int = (await on.admin.get(on.url)).json()["manifestVersion"]
    return version


async def new_draft(on: Bench, *, consensus: bool = True) -> dict[str, Any]:
    snapshot_id = str(uuid.uuid7())
    response = await on.admin.post(
        f"{on.url}/snapshots",
        json={
            "id": snapshot_id,
            "manifestVersion": await manifest_version(on),
            "consensus": consensus,
            "notes": notes(snapshot_id, on.ring.epoch),
        },
    )
    assert response.status_code == 201, response.text
    draft: dict[str, Any] = response.json()
    return draft


async def contents(on: Bench) -> tuple[list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
    """A patient, its study and series, a source asset, a mask with its derived asset and a
    grade: the entries, the mask annotation and the grade annotation."""
    tree = await on.lab.tree()
    source = await on.lab.asset(tree.series[0])
    derived = await on.lab.asset(tree.series[0], role="derived")
    mask = await on.lab.annotate(on.admin, "mask", "series", tree.series[0], assets=[derived])
    grade = await on.lab.annotate(on.admin, "grade", "patient", tree.patient)
    entries = [
        {"kind": "patient", "id": tree.patient},
        {"kind": "study", "id": tree.studies[0]},
        {"kind": "series", "id": tree.series[0]},
        {"kind": "asset", "id": source},
        {"kind": "asset", "id": derived},
        {"kind": "annotation", "id": mask["id"], "revision": mask["revision"]},
        {"kind": "annotation", "id": grade["id"], "revision": grade["revision"]},
    ]
    return entries, mask, grade


async def sealed(on: Bench, entries: list[dict[str, Any]]) -> dict[str, Any]:
    draft = await new_draft(on)
    added = await on.admin.post(
        f"{on.url}/snapshots/{draft['id']}/entries", json={"entries": entries}
    )
    assert added.status_code == 200, added.text
    setup = on.ring.setup
    signed = statement(setup.identity, setup.admin_id, await on.root(), draft, entries)
    response = await on.admin.post(
        f"{on.url}/snapshots/{draft['id']}:seal", json={"statement": signed}
    )
    assert response.status_code == 200, response.text
    snapshot: dict[str, Any] = response.json()
    return snapshot


async def all_pages(on: Bench, path: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    after: str | None = None
    while True:
        params: dict[str, Any] = {"limit": 2}
        if after:
            params["after"] = after
        page = (await on.admin.get(f"{on.url}{path}", params=params)).json()
        items += page["items"]
        after = page["next"]
        if after is None:
            return items


async def test_snapshots_are_for_admins_only(bench: Bench, sign_in: SignIn) -> None:  # noqa: F811
    draft = await new_draft(bench)
    viewer = await bench.ring.join(sign_in, role="viewer")
    stranger, _ = await sign_in(f"stranger-{uuid.uuid4().hex[:8]}@example.org")
    members: list[Member] = [bench.lab.annotator, bench.lab.third, viewer]
    path = f"/snapshots/{draft['id']}"
    calls: list[tuple[str, str, Any]] = [
        ("get", "/snapshots", None),
        ("post", "/snapshots", {}),
        ("get", path, None),
        ("post", f"{path}/entries", {"entries": []}),
        ("post", f"{path}:seal", {}),
        ("get", f"{path}/entries", None),
        ("get", f"{path}/annotations", None),
        ("delete", path, None),
    ]
    for method, url, body in calls:
        kwargs: dict[str, Any] = {"json": body} if body is not None else {}
        for member in members:
            response = await member.http.request(method.upper(), f"{bench.url}{url}", **kwargs)
            assert (response.status_code, problem_type(response)) == (403, "forbidden"), url
        response = await stranger.request(method.upper(), f"{bench.url}{url}", **kwargs)
        assert response.status_code == 404, (method, url)


async def test_drafts_and_entries_are_checked(bench: Bench) -> None:  # noqa: F811
    version = await manifest_version(bench)
    snapshot_id = str(uuid.uuid7())
    body = {
        "id": snapshot_id,
        "manifestVersion": version,
        "consensus": False,
        "notes": notes(str(uuid.uuid7()), bench.ring.epoch),
    }
    refused = await bench.admin.post(f"{bench.url}/snapshots", json=body)
    assert (refused.status_code, problem_type(refused)) == (422, "invalid-notes")
    body["notes"] = notes(snapshot_id, bench.ring.epoch)
    old = await bench.admin.post(f"{bench.url}/snapshots", json={**body, "manifestVersion": 1})
    assert (old.status_code, problem_type(old)) == (409, "manifest-changed")
    stale = await bench.admin.post(
        f"{bench.url}/snapshots", json={**body, "notes": notes(snapshot_id, bench.ring.epoch + 1)}
    )
    assert (stale.status_code, problem_type(stale)) == (409, "stale-epoch")
    assert (await bench.admin.post(f"{bench.url}/snapshots", json=body)).status_code == 201
    taken = await bench.admin.post(f"{bench.url}/snapshots", json=body)
    assert (taken.status_code, problem_type(taken)) == (409, "id-taken")

    entries, mask, _ = await contents(bench)
    url = f"{bench.url}/snapshots/{snapshot_id}/entries"

    async def add(items: list[dict[str, Any]]) -> Any:
        return await bench.admin.post(url, json={"entries": items})

    twice = await add([entries[0], entries[0]])
    assert (twice.status_code, problem_type(twice)) == (422, "duplicate-entry")
    no_revision = await add([{"kind": "annotation", "id": mask["id"]}])
    assert (no_revision.status_code, problem_type(no_revision)) == (422, "invalid-revision")
    wrong_kind = await add([{"kind": "series", "id": entries[0]["id"]}])
    assert (wrong_kind.status_code, problem_type(wrong_kind)) == (422, "unknown-object")
    revised = await bench.lab.revise(bench.admin, mask)
    assert revised.status_code == 201, revised.text
    old_revision = await add([entries[5]])
    assert (old_revision.status_code, problem_type(old_revision)) == (409, "stale-revision")
    entries[5]["revision"] = revised.json()["revision"]
    first = await add(entries[:3])
    assert first.json() == {"added": 3, "total": 3}
    again = await add(entries)
    assert again.json() == {"added": len(entries) - 3, "total": len(entries)}

    # Sealing: the derived asset must be there, the statement must be the caller's and exact.
    setup = bench.ring.setup
    root = await bench.root()
    draft = (await bench.admin.get(f"{bench.url}/snapshots/{snapshot_id}")).json()
    assert draft["sealed"] is None and draft["entries"] == len(entries)
    seal = f"{bench.url}/snapshots/{snapshot_id}:seal"
    for wrong in (
        statement(setup.identity, setup.admin_id, root, draft, entries[:-1]),
        statement(setup.identity, setup.admin_id, root, draft, entries, consensus=True),
        statement(setup.identity, setup.admin_id, root, draft, entries, manifest_version=1),
        statement(Identity(), setup.admin_id, root, draft, entries),
        statement(setup.identity, setup.admin_id, os.urandom(32), draft, entries),
    ):
        refused = await bench.admin.post(seal, json={"statement": wrong})
        assert (refused.status_code, problem_type(refused)) == (422, "invalid-statement")
    signed = statement(setup.identity, setup.admin_id, root, draft, entries)
    done = await bench.admin.post(seal, json={"statement": signed})
    assert done.status_code == 200, done.text
    out = done.json()
    assert out["sealed"] is not None and out["statement"] == signed
    assert out["counts"] == {"patient": 1, "study": 1, "series": 1, "asset": 2, "annotation": 2}
    retry = await bench.admin.post(seal, json={"statement": signed})
    assert retry.status_code == 200
    fixed = await add([{"kind": "patient", "id": await bench.lab.data.patient()}])
    assert (fixed.status_code, problem_type(fixed)) == (409, "snapshot-sealed")
    events = [e for e in await bench.events() if e["action"].startswith("snapshot.")]
    assert [(e["action"], e["objectId"]) for e in events] == [("snapshot.create", snapshot_id)]


async def test_a_seal_needs_every_derived_asset(bench: Bench) -> None:  # noqa: F811
    entries, _, _ = await contents(bench)
    without = [e for e in entries if e["id"] != entries[4]["id"]]
    draft = await new_draft(bench)
    url = f"{bench.url}/snapshots/{draft['id']}"
    assert (await bench.admin.post(f"{url}/entries", json={"entries": without})).status_code == 200
    setup = bench.ring.setup
    signed = statement(setup.identity, setup.admin_id, await bench.root(), draft, without)
    refused = await bench.admin.post(f"{url}:seal", json={"statement": signed})
    assert (refused.status_code, problem_type(refused)) == (422, "missing-derived-asset")
    empty = await new_draft(bench)
    nothing = await bench.admin.post(
        f"{bench.url}/snapshots/{empty['id']}:seal", json={"statement": signed}
    )
    assert (nothing.status_code, problem_type(nothing)) == (422, "no-entries")


async def test_a_snapshot_keeps_its_revisions(bench: Bench) -> None:  # noqa: F811
    entries, mask, grade = await contents(bench)
    submitted = await bench.lab.status(bench.admin, grade, "submitted")
    assert submitted.status_code == 200, submitted.text
    snapshot = await sealed(bench, entries)
    snapshot_url = f"/snapshots/{snapshot['id']}"

    # The annotations change after the snapshot.
    revised = await bench.lab.revise(bench.admin, mask)
    assert revised.status_code == 201, revised.text
    later = await bench.admin.get(f"{bench.url}/annotations/{grade['id']}")
    drafted = await bench.lab.revise(bench.admin, later.json(), status="draft")
    assert drafted.json()["status"] == "draft", drafted.text

    listed = await all_pages(bench, f"{snapshot_url}/entries")
    assert sorted((e["kind"], e["id"], e["revision"]) for e in listed) == sorted(
        (e["kind"], e["id"], e.get("revision")) for e in entries
    )
    by_id = {e["id"]: e for e in listed}
    assert (by_id[mask["id"]]["task"], by_id[mask["id"]]["status"]) == ("mask", "draft")
    assert (by_id[grade["id"]]["task"], by_id[grade["id"]]["status"]) == ("grade", "submitted")
    assert by_id[entries[0]["id"]]["task"] is None
    annotations = {a["id"]: a for a in await all_pages(bench, f"{snapshot_url}/annotations")}
    assert annotations[mask["id"]]["revision"] == 1
    assert annotations[mask["id"]]["payload"] == mask["payload"]
    assert annotations[grade["id"]]["status"] == "submitted"
    # A snapshot made while annotations were reviewed lists what it recorded; its annotations
    # read an acceptance as submitted.
    async with bench.sessionmaker() as db:
        await db.execute(
            update(StoredEntry)
            .where(StoredEntry.object_id == uuid.UUID(grade["id"]))
            .values(status=RevisionStatus.ACCEPTED)
        )
        await db.commit()
    listed = await all_pages(bench, f"{snapshot_url}/entries")
    assert {e["id"]: e["status"] for e in listed}[grade["id"]] == "accepted"
    annotations = {a["id"]: a for a in await all_pages(bench, f"{snapshot_url}/annotations")}
    assert annotations[grade["id"]]["status"] == "submitted"
    listing = (await bench.admin.get(f"{bench.url}/snapshots")).json()["items"]
    assert snapshot["id"] in {s["id"] for s in listing}

    # An export of the snapshot takes revision 1; an ordinary export refuses it.
    worker = await bench.register()
    root = await bench.root()
    plain = await bench.new_draft(worker)
    old = bench.grant(worker, "annotation", mask["id"], root, revision=1)
    refused = await bench.add(plain, [old])
    assert (refused.status_code, problem_type(refused)) == (409, "stale-revision")
    body: dict[str, Any] = {
        "id": str(uuid.uuid7()),
        "worker": worker.id,
        "destination": "host",
        "parameters": bench.parameters(worker, root),
        "snapshot": snapshot["id"],
    }
    created = await bench.admin.post(f"{bench.url}/exports", json=bench.signed(body, root))
    assert created.status_code == 201, created.text
    assert created.json()["snapshot"] == snapshot["id"]
    export_id = body["id"]
    outside = await bench.add(
        export_id, [bench.grant(worker, "annotation", mask["id"], root, revision=2)]
    )
    assert (outside.status_code, problem_type(outside)) == (422, "outside-snapshot")
    stranger = await bench.lab.data.patient()
    outside = await bench.add(export_id, [bench.grant(worker, "patient", stranger, root)])
    assert (outside.status_code, problem_type(outside)) == (422, "outside-snapshot")
    items = [
        bench.grant(worker, e["kind"], e["id"], root, revision=e.get("revision")) for e in entries
    ]
    added = await bench.add(export_id, items)
    assert added.status_code == 200, added.text
    started = await bench.start(export_id)
    assert started.status_code == 200, started.text
    lease = await worker.claim_export()
    assert lease is not None and lease["export"] == export_id
    page = await worker.page(lease, kind="annotation")
    assert page.status_code == 200, page.text
    envelopes = {o["envelope"]["id"]: o["envelope"] for o in page.json()["objects"]}
    assert envelopes[mask["id"]]["revision"] == 1
    assert envelopes[grade["id"]]["status"] == "submitted"

    # Other projects' snapshots and drafts cannot be exported.
    draft = await new_draft(bench)
    unsealed = await bench.admin.post(
        f"{bench.url}/exports",
        json=bench.signed({**body, "id": str(uuid.uuid7()), "snapshot": draft["id"]}, root),
    )
    assert (unsealed.status_code, problem_type(unsealed)) == (422, "unknown-snapshot")

    # Deleting the snapshot leaves the export, without its snapshot.
    deleted = await bench.admin.delete(f"{bench.url}{snapshot_url}")
    assert deleted.status_code == 204
    assert (await bench.detail(export_id))["snapshot"] is None
    assert (await bench.admin.get(f"{bench.url}{snapshot_url}")).status_code == 404


async def test_a_deleted_annotation_stays_in_its_snapshot(bench: Bench) -> None:  # noqa: F811
    entries, mask, grade = await contents(bench)
    snapshot = await sealed(bench, entries)
    gone = await bench.admin.delete(f"{bench.url}/annotations/{grade['id']}")
    assert gone.status_code == 204, gone.text
    future = datetime.now(UTC) + timedelta(days=1)
    async with bench.sessionmaker() as db:
        await purge_tombstones(db, future)
        await db.commit()
    annotations = await all_pages(bench, f"/snapshots/{snapshot['id']}/annotations")
    kept = {a["id"]: a for a in annotations}
    assert kept[grade["id"]]["deletedAt"] is not None
    assert kept[mask["id"]]["deletedAt"] is None

    # An export of the snapshot still takes it.
    worker = await bench.register()
    root = await bench.root()
    body: dict[str, Any] = {
        "id": str(uuid.uuid7()),
        "worker": worker.id,
        "destination": "host",
        "parameters": bench.parameters(worker, root),
        "snapshot": snapshot["id"],
    }
    created = await bench.admin.post(f"{bench.url}/exports", json=bench.signed(body, root))
    assert created.status_code == 201, created.text
    items = [
        bench.grant(worker, e["kind"], e["id"], root, revision=e.get("revision")) for e in entries
    ]
    assert (await bench.add(body["id"], items)).status_code == 200
    assert (await bench.start(body["id"])).status_code == 200
    lease = await worker.claim_export()
    assert lease is not None
    page = await worker.page(lease, kind="annotation")
    assert {o["envelope"]["id"] for o in page.json()["objects"]} == {mask["id"], grade["id"]}

    # Deleting the patient's data releases it: the purge takes it.
    patient = entries[0]["id"]
    assert (await bench.admin.delete(f"{bench.url}/patients/{patient}")).status_code == 204
    async with bench.sessionmaker() as db:
        await purge_tombstones(db, future)
        await db.commit()
    annotations = await all_pages(bench, f"/snapshots/{snapshot['id']}/annotations")
    assert annotations == []


async def test_snapshot_drafts_are_swept(bench: Bench, settings: Settings) -> None:  # noqa: F811
    old, fresh = await new_draft(bench), await new_draft(bench)
    entries, _, _ = await contents(bench)
    keep = await sealed(bench, entries)
    async with bench.sessionmaker() as db:
        await db.execute(
            update(Snapshot)
            .where(Snapshot.id.in_([uuid.UUID(old["id"]), uuid.UUID(keep["id"])]))
            .values(created_at=datetime.now(UTC) - timedelta(hours=25))
        )
        await db.commit()
    async with bench.sessionmaker() as db:
        await delete_stale_drafts(db, settings)
        await db.commit()
    url = f"{bench.url}/snapshots"
    assert (await bench.admin.get(f"{url}/{old['id']}")).status_code == 404
    assert (await bench.admin.get(f"{url}/{fresh['id']}")).status_code == 200
    assert (await bench.admin.get(f"{url}/{keep['id']}")).status_code == 200
    deletes = [e for e in await bench.events() if e["action"] == "snapshot.delete"]
    assert [(e["objectId"], e["actorId"]) for e in deletes] == [(old["id"], None)]
