"""The process log (spec §12): members store their sessions' encrypted batches, admins list
them and grant them to an export worker, which reads them with the sessions' rows."""

import json
import os
import uuid
from typing import Any

from signing import b64
from test_annotation_sessions import _sessions, _start
from test_annotations import TASKS, Lab, lab, manifest_text  # noqa: F401
from test_data import (
    _bucket_configured,  # noqa: F401 (a session fixture)
    data,  # noqa: F401 (a fixture)
)
from test_exports import Bench, bench  # noqa: F401
from test_manifests import publication
from test_projects import problem_type

from yggdrasil_processor.crypto import BoundContext, seal_bound_object


def _log(setup: Lab, session: str, seq: int) -> str:
    return f"{_sessions(setup)}/{session}/log/{seq}"


def _batch(epoch: int = 1, size: int = 200) -> dict[str, Any]:
    return {"id": str(uuid.uuid7()), "epoch": epoch, "ciphertext": b64(os.urandom(size))}


async def test_members_store_their_sessions_batches(lab: Lab) -> None:  # noqa: F811
    http = lab.annotator.http
    session = await _start(lab, http)
    first = _batch()
    stored = await http.put(_log(lab, session, 0), json=first)
    assert stored.status_code == 201, stored.text
    assert stored.json() | {"created": None} == {
        "id": first["id"],
        "sessionId": session,
        "userId": str(lab.annotator.id),
        "seq": 0,
        "epoch": 1,
        "size": 200,
        "discarded": False,
        "created": None,
    }
    # A retry is the same batch; another one at that place is refused.
    again = await http.put(_log(lab, session, 0), json=first)
    assert again.status_code == 200, again.text
    other = await http.put(_log(lab, session, 0), json=_batch())
    assert (other.status_code, problem_type(other)) == (409, "log-batch-exists")
    # Its ID is its own.
    taken = await http.put(_log(lab, session, 1), json=first)
    assert (taken.status_code, problem_type(taken)) == (409, "id-taken")
    # The current epoch only; an ended session still takes its last batches.
    stale = await http.put(_log(lab, session, 1), json=_batch(epoch=2))
    assert (stale.status_code, problem_type(stale)) == (409, "stale-epoch")
    ended = await http.post(f"{_sessions(lab)}/{session}/end", json={})
    assert ended.status_code == 200, ended.text
    late = await http.put(_log(lab, session, 1), json=_batch())
    assert late.status_code == 201, late.text

    # Another member's session is not theirs; only those who export list batches.
    foreign = await lab.other.http.put(_log(lab, session, 2), json=_batch())
    assert (foreign.status_code, problem_type(foreign)) == (404, "not-found")
    tiny = await http.put(_log(lab, session, 2), json={**_batch(), "ciphertext": b64(b"x")})
    assert tiny.status_code == 422
    listed = await http.get(f"{lab.url}/annotation-log")
    assert listed.status_code == 403

    page = await lab.admin.get(f"{lab.url}/annotation-log", params={"limit": 1})
    assert page.status_code == 200, page.text
    assert [batch["seq"] for batch in page.json()["batches"]] == [0]
    rest = await lab.admin.get(f"{lab.url}/annotation-log", params={"after": page.json()["next"]})
    assert [batch["seq"] for batch in rest.json()["batches"]] == [1]
    assert rest.json()["next"] is None

    # With their ciphertext, for the statistics page (admins who export, as the listing).
    sealed = await http.get(f"{lab.url}/annotation-log/batches")
    assert sealed.status_code == 403
    first_page = await lab.admin.get(f"{lab.url}/annotation-log/batches", params={"limit": 1})
    assert first_page.status_code == 200, first_page.text
    [read] = first_page.json()["batches"]
    assert (read["id"], read["seq"], read["ciphertext"]) == (first["id"], 0, first["ciphertext"])
    following = await lab.admin.get(
        f"{lab.url}/annotation-log/batches", params={"after": first_page.json()["next"]}
    )
    assert [batch["seq"] for batch in following.json()["batches"]] == [1]
    assert following.json()["next"] is None
    too_many = await lab.admin.get(f"{lab.url}/annotation-log/batches", params={"limit": 101})
    assert too_many.status_code == 422


async def test_members_read_their_own_batches_only(lab: Lab) -> None:  # noqa: F811
    mine = await _start(lab, lab.annotator.http)
    theirs = await _start(lab, lab.other.http)
    own = [_batch(), _batch()]
    for seq, batch in enumerate(own):
        stored = await lab.annotator.http.put(_log(lab, mine, seq), json=batch)
        assert stored.status_code == 201, stored.text
    other = _batch()
    stored = await lab.other.http.put(_log(lab, theirs, 0), json=other)
    assert stored.status_code == 201, stored.text

    # Each member reads their own sessions' batches, with their ciphertext, and nobody else's.
    page = await lab.annotator.http.get(f"{lab.url}/annotation-log/mine", params={"limit": 1})
    assert page.status_code == 200, page.text
    rest = await lab.annotator.http.get(
        f"{lab.url}/annotation-log/mine", params={"after": page.json()["next"]}
    )
    assert rest.json()["next"] is None
    read = page.json()["batches"] + rest.json()["batches"]
    assert [(b["id"], b["ciphertext"]) for b in read] == [
        (b["id"], b["ciphertext"]) for b in sorted(own, key=lambda b: b["id"])
    ]
    assert {b["userId"] for b in read} == {str(lab.annotator.id)}
    others = await lab.other.http.get(f"{lab.url}/annotation-log/mine")
    assert [b["id"] for b in others.json()["batches"]] == [other["id"]]
    # An admin's own: none here (they read everyone's through the batches route).
    admin = await lab.admin.get(f"{lab.url}/annotation-log/mine")
    assert admin.status_code == 200, admin.text
    assert admin.json()["batches"] == []


async def test_a_project_without_a_log_refuses_batches(lab: Lab) -> None:  # noqa: F811
    document = json.loads(manifest_text(3, TASKS))
    document["settings"] = {"processLog": "off"}
    body = publication(lab.data.ring.setup, json.dumps(document))
    published = await lab.admin.post(f"{lab.url}/manifests", json=body)
    assert published.status_code == 201, published.text
    session = await _start(lab, lab.annotator.http)
    refused = await lab.annotator.http.put(_log(lab, session, 0), json=_batch())
    assert (refused.status_code, problem_type(refused)) == (409, "process-log-off")


async def test_exports_carry_the_log(bench: Bench) -> None:  # noqa: F811
    setup, http = bench.lab, bench.lab.annotator.http
    worker = await bench.register()
    root = await bench.root()
    export_id = await bench.new_draft(worker)
    session = await _start(setup, http)
    key = os.urandom(32)
    batch_id = str(uuid.uuid7())
    project_id = str(bench.ring.setup.id)
    sealed = seal_bound_object(
        key,
        b'{"events":[]}',
        BoundContext.annotation_log(project_id, session, 0),
        object_id=batch_id,
    )
    stored = await http.put(
        _log(setup, session, 0), json={"id": batch_id, "epoch": 1, "ciphertext": b64(sealed)}
    )
    assert stored.status_code == 201, stored.text

    unknown = bench.grant(worker, "annotation-log", str(uuid.uuid7()), root)
    refused = await bench.add(export_id, [unknown])
    assert (refused.status_code, problem_type(refused)) == (422, "unknown-object")
    items, _ = await bench.selection(worker, root)
    log = bench.grant(worker, "annotation-log", batch_id, root, key=key)
    added = await bench.add(export_id, [*items, log])
    assert added.status_code == 200, added.text
    assert (await bench.start(export_id)).status_code == 200

    lease = await worker.claim_export()
    assert lease is not None
    page = await worker.page(lease, kind="annotation-log")
    assert page.status_code == 200, page.text
    assert page.json()["objects"] == [
        {
            "kind": "annotation-log",
            "id": batch_id,
            "session": session,
            "reader": str(setup.annotator.id),
            "seq": 0,
            "discarded": False,
            "payload": b64(sealed),
            "key": {"epoch": 1, "grant": log["grant"]},
        }
    ]
    every = await worker.page(lease)
    kinds = [item["kind"] for item in every.json()["objects"]]
    assert kinds.count("annotation-log") == 1
