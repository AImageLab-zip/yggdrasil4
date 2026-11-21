"""Annotations: records, revisions, transitions, scoping, derived assets, progress, the queue
and orphan checks, against the compose Postgres and RustFS."""

import hashlib
import json
import os
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
import pytest
from conftest import SignIn
from signing import b64, signed_payload, signer_of
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_data import (
    SEED,
    Data,
    _bucket_configured,  # noqa: F401 (a session fixture)
    asset_body,
    container_length,
    data,  # noqa: F401 (a fixture)
    meta,
    upload,
)
from test_manifests import publication
from test_members import Member
from test_projects import problem_type

from ygg_api import contracts
from ygg_api.annotations.models import Method
from ygg_api.annotations.service import Payload, Target, insert_processor_result
from ygg_api.data.models import KeyMode
from ygg_api.errors import ProblemError
from ygg_api.projects.models import Project
from yggdrasil_processor.crypto import SEALED_KEY_BYTES

LABEL = {"id": "tumour", "name": "Tumour", "color": "#E5484D"}
TASKS: list[dict[str, Any]] = [
    {
        "id": "grade",
        "name": "Grade",
        "type": "ygg.classification.single@1",
        "level": "patient",
        "required": True,
        "config": {"options": [{"id": "lgg", "name": "LGG"}, {"id": "hgg", "name": "HGG"}]},
    },
    {
        "id": "visit",
        "name": "Visit quality",
        "type": "ygg.classification.boolean@1",
        "level": "study",
        "required": True,
    },
    {
        "id": "finding",
        "name": "Finding",
        "type": "ygg.classification.single@1",
        "level": "series",
        "modality": "ct",
        "required": True,
        "readers": 2,
        "config": {"options": [{"id": "normal", "name": "Normal"}, {"id": "mass", "name": "Mass"}]},
    },
    {
        "id": "slice",
        "name": "Slice quality",
        "type": "ygg.classification.boolean@1",
        "level": "asset",
        "modality": "ct",
        "required": True,
    },
    {
        "id": "lesion",
        "name": "Lesions",
        "type": "ygg.geometry.box@1",
        "level": "series",
        "modality": "ct",
        "config": {"labels": [LABEL]},
    },
    {
        "id": "lesion-type",
        "name": "Lesion type",
        "type": "ygg.classification.single@1",
        "level": "region",
        "regionOf": "lesion",
        "config": {"options": [{"id": "a", "name": "A"}, {"id": "b", "name": "B"}]},
    },
    {
        "id": "mask",
        "name": "Mask",
        "type": "ygg.segmentation.labelmap@1",
        "level": "series",
        "modality": "ct",
        "config": {"labels": [LABEL]},
    },
    {
        "id": "note",
        "name": "Note",
        "type": "ygg.value.text@1",
        "level": "series",
        "modality": "ct",
        "required": True,
        "showIf": {"op": "eq", "ref": "grade", "value": "hgg"},
    },
    {
        "id": "auto",
        "name": "Automatic finding",
        "type": "ygg.classification.boolean@1",
        "level": "series",
        "modality": "mri",
        "autoAccept": True,
    },
]
for _task in TASKS:
    # These tests predate independent opinions (`test_multi_annotator.py`): every reader
    # sees the others' annotations, as before.
    _task["independent"] = False
TYPES = {task["id"]: task["type"] for task in TASKS}
ENVELOPE = "urn:ygg:schema:annotation:envelope:1"


def manifest_text(version: int, tasks: list[dict[str, Any]] = TASKS) -> str:
    document = json.loads(SEED)
    document["manifestVersion"] = version
    document["tasks"] = tasks
    return json.dumps(document)


def payload(epoch: int = 1) -> dict[str, Any]:
    return {"enc": b64(os.urandom(64)), "epoch": epoch}


def envelope(annotation: dict[str, Any]) -> dict[str, Any]:
    keys = ("id", "task", "type", "target", "provenance", "status", "revision", "created")
    return {key: annotation[key] for key in (*keys, "modified")}


@dataclass
class Tree:
    patient: str
    studies: list[str]
    series: list[str]
    """One per study."""


@dataclass
class Lab:
    """An active project with the task manifest (version 2) and its members."""

    data: Data
    annotator: Member
    other: Member
    """A second annotator."""
    scoped: Member
    """An annotator limited to the second site."""
    third: Member
    """A third annotator."""

    @property
    def url(self) -> str:
        return self.data.url

    @property
    def admin(self) -> httpx2.AsyncClient:
        return self.data.admin

    async def tree(
        self,
        site: int = 0,
        studies: int = 1,
        modality: str = "ct",
        plugin: str = "ygg.volume@1",
        expected: int | None = None,
    ) -> Tree:
        patient = await self.data.patient(site)
        made = Tree(patient, [], [])
        for ordinal in range(studies):
            study = await self.data.post(
                "/studies",
                {
                    "id": str(uuid.uuid7()),
                    "patientId": patient,
                    "ordinal": ordinal,
                    "encMeta": meta(),
                },
            )
            series = await self.data.post(
                "/series",
                {
                    "id": str(uuid.uuid7()),
                    "studyId": study["id"],
                    "modality": modality,
                    "plugin": plugin,
                    "encMeta": meta(),
                    **({"expectedAssets": expected} if expected else {}),
                },
            )
            made.studies.append(study["id"])
            made.series.append(series["id"])
        return made

    async def asset(self, series: str, *, role: str = "source", http: Any = None) -> str:
        """A complete asset of the series."""
        content = os.urandom(container_length(100))
        body = asset_body(series, content, role=role)
        slots = await (http or self.admin).post(f"{self.url}/assets", json={"assets": [body]})
        assert slots.status_code == 201, slots.text
        await upload(slots.json()["slots"][0], content)
        done = await (http or self.admin).post(f"{self.url}/assets/{body['id']}/complete")
        assert done.status_code == 200, done.text
        return str(body["id"])

    def body(
        self, task: str, kind: str, target: str, *, version: int = 2, **extra: Any
    ) -> dict[str, Any]:
        return {
            "id": str(uuid.uuid7()),
            "task": f"{task}@{version}",
            "type": TYPES[task],
            "target": {"kind": kind, "id": target},
            "payload": payload(),
            **extra,
        }

    def sign(
        self,
        http: httpx2.AsyncClient,
        payload: dict[str, Any],
        *,
        annotation_id: str,
        revision: int,
        target: dict[str, Any],
        task: str,
        consensus: str | None = None,
        derived_from: Any = (),
        author: str | None = None,
    ) -> dict[str, Any]:
        """``payload`` signed by ``http``'s member (YGG1 1.7 §6.5), as their client does, of an
        annotation by ``author`` (the signer by default)."""
        user, identity = signer_of(http)
        setup = self.data.ring.setup
        assert setup.log.root is not None
        return signed_payload(
            identity,
            user,
            setup.log.root,
            setup.id,
            annotation_id=annotation_id,
            revision=revision,
            target=target,
            task=task,
            payload=payload,
            consensus=consensus,
            derived_from=derived_from,
            author=author,
        )

    def signed_body(self, http: httpx2.AsyncClient, body: dict[str, Any]) -> dict[str, Any]:
        """A create request ``body`` with its payload signed by ``http``'s member."""
        return {
            **body,
            "payload": self.sign(
                http,
                body["payload"],
                annotation_id=body["id"],
                revision=1,
                target=body["target"],
                task=body["task"],
                consensus=body.get("consensus"),
                derived_from=(body.get("provenance") or {}).get("derivedFrom", ()),
            ),
        }

    async def post(self, http: httpx2.AsyncClient, body: dict[str, Any]) -> httpx2.Response:
        """Create the annotation of ``body``, its payload signed by ``http``'s member."""
        return await http.post(f"{self.url}/annotations", json=self.signed_body(http, body))

    async def create(
        self, http: httpx2.AsyncClient, task: str, kind: str, target: str, **extra: Any
    ) -> httpx2.Response:
        body = self.signed_body(http, self.body(task, kind, target, **extra))
        return await http.post(f"{self.url}/annotations", json=body)

    async def annotate(
        self, http: httpx2.AsyncClient, task: str, kind: str, target: str, **extra: Any
    ) -> dict[str, Any]:
        response = await self.create(http, task, kind, target, **extra)
        assert response.status_code == 201, response.text
        result: dict[str, Any] = response.json()
        return result

    async def status(
        self, http: httpx2.AsyncClient, annotation: dict[str, Any], status: str, **extra: Any
    ) -> httpx2.Response:
        body = {"status": status, "revision": annotation["revision"], **extra}
        return await http.post(f"{self.url}/annotations/{annotation['id']}/status", json=body)

    async def revise(
        self, http: httpx2.AsyncClient, annotation: dict[str, Any], **extra: Any
    ) -> httpx2.Response:
        body = {
            "revision": annotation["revision"] + 1,
            "task": annotation["task"],
            "payload": payload(),
            **extra,
        }
        body["payload"] = self.sign(
            http,
            body["payload"],
            annotation_id=annotation["id"],
            revision=body["revision"],
            target=annotation["target"],
            task=body["task"],
            consensus=annotation.get("consensus"),
            derived_from=(body.get("provenance") or {}).get("derivedFrom", ()),
            author=annotation["provenance"]["actor"]["id"],
        )
        return await http.post(f"{self.url}/annotations/{annotation['id']}/revisions", json=body)

    async def publish(self, version: int, tasks: list[dict[str, Any]]) -> httpx2.Response:
        body = publication(self.data.ring.setup, manifest_text(version, tasks))
        response = await self.admin.post(f"{self.url}/manifests", json=body)
        if response.status_code != 201:
            await self.data.ring.resync()
        return response


async def member(owner: Data, sign_in: SignIn, **update: Any) -> Member:
    joined = await owner.ring.join(sign_in, role="annotator")
    if update:
        patched = await owner.admin.patch(f"{owner.url}/members/{joined.id}", json=update)
        assert patched.status_code == 200, patched.text
    return joined


@pytest.fixture
async def lab(data: Data, sign_in: SignIn) -> Lab:  # noqa: F811
    setup = Lab(
        data,
        annotator=await member(data, sign_in),
        other=await member(data, sign_in),
        scoped=await member(data, sign_in, siteId=data.sites[1]),
        third=await member(data, sign_in),
    )
    published = await setup.publish(2, TASKS)
    assert published.status_code == 201, published.text
    return setup


# --- Records ----------------------------------------------------------------------------------


async def test_create_read_list_and_envelope(lab: Lab) -> None:
    tree = await lab.tree()
    body = lab.body("finding", "series", tree.series[0], status="submitted")
    body = lab.signed_body(lab.annotator.http, body)
    created = await lab.annotator.http.post(f"{lab.url}/annotations", json=body)
    assert created.status_code == 201, created.text
    annotation = created.json()
    assert annotation["id"] == body["id"]
    assert (annotation["status"], annotation["revision"], annotation["task"]) == (
        "submitted",
        1,
        "finding@2",
    )
    assert annotation["provenance"] == {
        "actor": {"kind": "user", "id": str(lab.annotator.id)},
        "method": "manual",
    }
    assert (annotation["patientId"], annotation["studyId"], annotation["seriesId"]) == (
        tree.patient,
        tree.studies[0],
        tree.series[0],
    )
    assert annotation["assetId"] is None and annotation["correction"] is False
    assert annotation["payload"] == {
        **body["payload"],
        "keyMode": "derived",
        "sealedKey": None,
        "signature": None,
        "statementHash": None,
    }
    assert annotation["siteId"] == lab.data.sites[0]
    assert list(contracts.validator(ENVELOPE).iter_errors(envelope(annotation))) == []

    retried = await lab.annotator.http.post(f"{lab.url}/annotations", json=body)
    assert (retried.status_code, retried.json()) == (200, annotation)
    stolen = await lab.other.http.post(f"{lab.url}/annotations", json=body)
    assert (stolen.status_code, problem_type(stolen)) == (409, "id-taken")

    fetched = await lab.data.ring.admin.get(f"{lab.url}/annotations/{body['id']}")
    assert fetched.json() == annotation
    listed = await lab.admin.get(f"{lab.url}/annotations", params={"targetId": tree.series[0]})
    assert [item["id"] for item in listed.json()["items"]] == [body["id"]]
    for params in ({"patientId": tree.patient}, {"seriesId": tree.series[0]}, {"task": "finding"}):
        found = (await lab.admin.get(f"{lab.url}/annotations", params=params)).json()["items"]
        assert [item["id"] for item in found] == [body["id"]], params
    none = await lab.admin.get(f"{lab.url}/annotations", params={"task": "grade"})
    assert none.json()["items"] == []

    actions = [event["action"] for event in (await lab.admin.get(f"{lab.url}/audit")).json()]
    assert actions[-1] == "annotation.create"


async def test_targets_and_tasks_are_checked(lab: Lab) -> None:
    ct, mri = await lab.tree(), await lab.tree(modality="mri")
    http = lab.annotator.http

    async def refused(code: int, slug: str, body: dict[str, Any]) -> None:
        response = await http.post(f"{lab.url}/annotations", json=body)
        assert (response.status_code, problem_type(response)) == (code, slug), response.text

    good = lab.body("finding", "series", ct.series[0])
    await refused(422, "unknown-task", {**good, "task": "nothing@2"})
    await refused(422, "unknown-task", {**good, "task": "finding@9"})
    await refused(422, "unknown-task", {**good, "task": "lesion@1"})  # Not in the seed's v1.
    await refused(422, "task-mismatch", {**good, "type": "ygg.classification.multi@1"})
    await refused(422, "task-mismatch", lab.body("grade", "series", ct.series[0]))
    await refused(422, "task-mismatch", lab.body("finding", "series", mri.series[0]))
    await refused(422, "unknown-target", lab.body("finding", "series", str(uuid.uuid7())))
    await refused(422, "unknown-target", lab.body("finding", "series", ct.patient))
    await refused(409, "stale-epoch", {**good, "payload": payload(epoch=2)})
    sealed = {**payload(), "keyMode": "sealed", "sealedKey": b64(bytes(SEALED_KEY_BYTES))}
    await refused(422, "invalid-key-mode", {**good, "payload": sealed})
    await refused(422, "validation", {**good, "status": "accepted"})
    await refused(422, "validation", {**good, "id": str(uuid.uuid4())})

    # Region-level tasks annotate the annotations of their `regionOf` task.
    box = await lab.annotate(http, "lesion", "series", ct.series[0])
    finding = await lab.annotate(http, "finding", "series", ct.series[0])
    await refused(422, "task-mismatch", lab.body("lesion-type", "annotation", finding["id"]))
    region = await lab.annotate(http, "lesion-type", "annotation", box["id"])
    assert (region["seriesId"], region["target"]) == (
        ct.series[0],
        {"kind": "annotation", "id": box["id"]},
    )

    # A deleted target is gone.
    deleted = await lab.admin.delete(f"{lab.url}/series/{mri.series[0]}")
    assert deleted.status_code == 204
    await refused(422, "unknown-target", lab.body("auto", "series", mri.series[0]))

    # Patient and study levels.
    assert (await lab.annotate(http, "grade", "patient", ct.patient))["studyId"] is None
    assert (await lab.annotate(http, "visit", "study", ct.studies[0]))["seriesId"] is None


async def test_revisions_are_append_only(
    lab: Lab, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    tree = await lab.tree()
    http = lab.annotator.http
    first = await lab.annotate(http, "finding", "series", tree.series[0])
    signed = lab.sign(
        http,
        payload(),
        annotation_id=first["id"],
        revision=2,
        target=first["target"],
        task="finding@2",
    )
    second_body = {"revision": 2, "task": "finding@2", "payload": signed, "status": "submitted"}
    url = f"{lab.url}/annotations/{first['id']}/revisions"
    second = await http.post(url, json=second_body)
    assert second.status_code == 201, second.text
    assert (second.json()["revision"], second.json()["status"]) == (2, "submitted")
    assert second.json()["created"] == first["created"]
    assert second.json()["modified"] > first["modified"]

    retried = await http.post(url, json=second_body)
    assert (retried.status_code, retried.json()) == (200, second.json())
    clash = await http.post(url, json={**second_body, "payload": payload()})
    assert (clash.status_code, problem_type(clash)) == (409, "revision-conflict")
    skip = await http.post(url, json={**second_body, "revision": 4})
    assert (skip.status_code, problem_type(skip)) == (409, "revision-conflict")
    other = await http.post(url, json={**second_body, "revision": 3, "task": "lesion@2"})
    assert (other.status_code, problem_type(other)) == (422, "task-mismatch")
    stranger = await lab.other.http.post(url, json={**second_body, "revision": 3})
    assert (stranger.status_code, problem_type(stranger)) == (403, "not-author")

    revisions = (await lab.admin.get(url)).json()
    assert [r["revision"] for r in revisions] == [1, 2]
    assert revisions[0]["payload"] == first["payload"]
    assert revisions[0]["status"] == "draft"
    assert revisions[1]["payload"] == second.json()["payload"]

    # Stored revisions cannot change, even from inside the database.
    async with sessionmaker() as db:
        with pytest.raises(DBAPIError, match="immutable"):
            await db.execute(text("UPDATE annotation_revisions SET epoch = 7"))

    actions = [event["action"] for event in (await lab.admin.get(f"{lab.url}/audit")).json()]
    assert actions[-2:] == ["annotation.create", "annotation.revise"]


async def test_transition_and_permission_matrix(lab: Lab, sign_in: SignIn) -> None:
    tree = await lab.tree()
    author, other, admin = lab.annotator.http, lab.other.http, lab.admin
    viewer = await lab.data.ring.join(sign_in, role="viewer")
    denied = await lab.create(viewer.http, "finding", "series", tree.series[0])
    assert (denied.status_code, problem_type(denied)) == (403, "forbidden")

    draft = await lab.annotate(author, "finding", "series", tree.series[0])
    for http in (author, admin):  # Nobody accepts or rejects any more.
        for verdict in ("accepted", "rejected"):
            gone = await lab.status(http, draft, verdict)
            assert (gone.status_code, problem_type(gone)) == (422, "validation")
    # Another reader's draft is not theirs to see (audit SEC-15), let alone submit.
    foreign = await lab.status(other, draft, "submitted")
    assert (foreign.status_code, problem_type(foreign)) == (404, "not-found")
    reason = {"enc": b64(os.urandom(48)), "id": str(uuid.uuid7()), "epoch": 1}
    with_reason = await lab.status(author, draft, "submitted", reason=reason)
    assert with_reason.status_code == 422
    submitted = await lab.status(author, draft, "submitted")
    assert submitted.json()["status"] == "submitted", submitted.text
    assert submitted.json()["correction"] is False
    again = await lab.status(author, draft, "submitted")
    assert (again.status_code, again.json()) == (200, submitted.json())

    # The author revises submitted work, which stays theirs to change.
    fixed = await lab.revise(author, submitted.json(), status="submitted")
    assert fixed.status_code == 201, fixed.text
    assert fixed.json()["status"] == "submitted"
    stale = await lab.status(author, submitted.json(), "submitted")
    assert (stale.status_code, problem_type(stale)) == (409, "revision-conflict")
    back = await lab.revise(author, fixed.json(), status="draft")
    assert back.json()["status"] == "draft", back.text

    # Only the author deletes; a draft again, it is not another reader's to see (SEC-15).
    stranger = await other.delete(f"{lab.url}/annotations/{draft['id']}")
    assert (stranger.status_code, problem_type(stranger)) == (404, "not-found")
    gone = await author.delete(f"{lab.url}/annotations/{draft['id']}")
    assert gone.status_code == 204
    assert (await admin.get(f"{lab.url}/annotations/{draft['id']}")).status_code == 404

    actions = [event["action"] for event in (await admin.get(f"{lab.url}/audit")).json()]
    assert actions[-5:] == [
        "annotation.create",
        "annotation.submit",
        "annotation.revise",
        "annotation.revise",
        "annotation.delete",
    ]


async def test_drafts_are_their_authors_and_the_admins(lab: Lab, sign_in: SignIn) -> None:
    """Owner decision on audit SEC-15: a viewer reads submitted answers only; another reader's
    drafts, and the draft revisions of their submitted answers, are for admins."""
    tree = await lab.tree()
    author, admin = lab.annotator.http, lab.admin
    viewer = await lab.data.ring.join(sign_in, role="viewer")
    draft = await lab.annotate(author, "finding", "series", tree.series[0])

    def ids(response: httpx2.Response) -> set[str]:
        assert response.status_code == 200, response.text
        return {item["id"] for item in response.json()["items"]}

    assert draft["id"] not in ids(await viewer.http.get(f"{lab.url}/annotations"))
    hidden = await viewer.http.get(f"{lab.url}/annotations/{draft['id']}")
    assert hidden.status_code == 404, hidden.text
    assert draft["id"] in ids(await admin.get(f"{lab.url}/annotations"))

    submitted = await lab.status(author, draft, "submitted")
    assert submitted.status_code == 200, submitted.text
    assert draft["id"] in ids(await viewer.http.get(f"{lab.url}/annotations"))
    revisions = f"{lab.url}/annotations/{draft['id']}/revisions"
    # The submitted state shows; the drafts written before it do not.
    current = submitted.json()
    revised = await lab.revise(author, current, status="submitted")
    assert revised.status_code == 201, revised.text
    seen = [revision["revision"] for revision in (await viewer.http.get(revisions)).json()]
    every = [revision["revision"] for revision in (await admin.get(revisions)).json()]
    own = [revision["revision"] for revision in (await author.get(revisions)).json()]
    assert every == own == [1, 2]
    assert seen == [2]


async def test_one_live_annotation_per_task_target_and_reader(lab: Lab) -> None:
    tree = await lab.tree()
    first = await lab.annotate(lab.annotator.http, "finding", "series", tree.series[0])
    twice = await lab.create(lab.annotator.http, "finding", "series", tree.series[0])
    assert (twice.status_code, problem_type(twice)) == (409, "annotation-exists")
    await lab.annotate(lab.other.http, "finding", "series", tree.series[0])
    await lab.annotate(lab.annotator.http, "lesion", "series", tree.series[0])
    deleted = await lab.annotator.http.delete(f"{lab.url}/annotations/{first['id']}")
    assert deleted.status_code == 204
    await lab.annotate(lab.annotator.http, "finding", "series", tree.series[0])


async def test_several_shapes_per_reader(lab: Lab) -> None:
    tree = await lab.tree()
    series = tree.series[0]
    # A geometry annotation is one shape: a reader draws as many as the target needs.
    shapes = [
        await lab.annotate(lab.annotator.http, "lesion", "series", series, status="submitted")
        for _ in range(2)
    ]
    assert len({shape["id"] for shape in shapes}) == 2
    # Readers, not shapes, complete a task and leave others' queues.
    lesion = {**next(task for task in TASKS if task["id"] == "lesion")}
    lesion |= {"required": True, "readers": 2}
    tasks = [lesion if task["id"] == "lesion" else task for task in TASKS]
    published = await lab.publish(3, tasks)
    assert published.status_code == 201, published.text

    async def lesion_progress() -> tuple[int, int]:
        progress = (await lab.annotator.http.get(f"{lab.url}/annotations/progress")).json()
        found = next(task for task in progress["tasks"] if task["task"] == "lesion")
        return found["completed"], found["byStatus"]["submitted"]

    assert await lesion_progress() == (0, 2)
    queued = (await lab.other.http.get(f"{lab.url}/annotations/next")).json()["item"]
    while queued and queued["target"]["id"] != series:
        queued = (
            await lab.other.http.get(
                f"{lab.url}/annotations/next", params={"after": queued["after"]}
            )
        ).json()["item"]
    assert queued is not None and "lesion" in queued["tasks"]
    await lab.annotate(lab.other.http, "lesion", "series", series, status="submitted", version=3)
    assert await lesion_progress() == (1, 3)
    # Other types keep one live annotation per reader.
    await lab.annotate(lab.annotator.http, "finding", "series", series, version=3)
    twice = await lab.create(lab.annotator.http, "finding", "series", series, version=3)
    assert (twice.status_code, problem_type(twice)) == (409, "annotation-exists")


async def test_site_scoping(lab: Lab) -> None:
    mine, theirs = await lab.tree(site=1), await lab.tree(site=0)
    scoped = lab.scoped.http
    outside = await lab.create(scoped, "finding", "series", theirs.series[0])
    assert (outside.status_code, problem_type(outside)) == (422, "unknown-target")
    inside = await lab.annotate(scoped, "finding", "series", mine.series[0])
    other = await lab.annotate(lab.annotator.http, "finding", "series", theirs.series[0])
    assert inside["siteId"] == lab.data.sites[1]

    seen = (await scoped.get(f"{lab.url}/annotations")).json()["items"]
    assert [item["id"] for item in seen] == [inside["id"]]
    assert (await scoped.get(f"{lab.url}/annotations/{other['id']}")).status_code == 404
    revisions = await scoped.get(f"{lab.url}/annotations/{other['id']}/revisions")
    assert revisions.status_code == 404
    everything = (await lab.admin.get(f"{lab.url}/annotations")).json()["items"]
    assert {item["id"] for item in everything} == {inside["id"], other["id"]}

    # Submitting works on the member's site only.
    away = await lab.status(scoped, other, "submitted")
    assert away.status_code == 404
    await lab.status(scoped, inside, "submitted")

    progress = (await scoped.get(f"{lab.url}/annotations/progress")).json()
    finding = next(task for task in progress["tasks"] if task["task"] == "finding")
    assert (finding["targets"], finding["byStatus"]["submitted"], finding["mine"]["submitted"]) == (
        1,
        1,
        1,
    )
    assert finding["byStatus"]["draft"] == 0


async def test_deletions_tombstone_annotations_below(lab: Lab) -> None:
    tree = await lab.tree(studies=2)
    http = lab.annotator.http
    box = await lab.annotate(http, "lesion", "series", tree.series[0])
    region = await lab.annotate(http, "lesion-type", "annotation", box["id"])
    kept = await lab.annotate(http, "finding", "series", tree.series[1])
    grade = await lab.annotate(http, "grade", "patient", tree.patient)
    since = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()

    assert (await http.delete(f"{lab.url}/annotations/{box['id']}")).status_code == 204
    synced = await lab.admin.get(f"{lab.url}/annotations", params={"updatedSince": since})
    deleted = {item["id"] for item in synced.json()["items"] if item["deletedAt"]}
    assert deleted == {box["id"], region["id"]}

    assert (await lab.admin.delete(f"{lab.url}/studies/{tree.studies[1]}")).status_code == 204
    live = (await lab.admin.get(f"{lab.url}/annotations")).json()["items"]
    assert [item["id"] for item in live] == [grade["id"]]
    assert kept["id"] not in {item["id"] for item in live}
    assert (await lab.admin.delete(f"{lab.url}/patients/{tree.patient}")).status_code == 204
    assert (await lab.admin.get(f"{lab.url}/annotations")).json()["items"] == []


# --- Processors -------------------------------------------------------------------------------


async def test_processor_results(lab: Lab, sessionmaker: async_sessionmaker[AsyncSession]) -> None:
    ct, mri = await lab.tree(), await lab.tree(modality="mri")
    sealed = Payload(
        enc=os.urandom(64),
        epoch=1,
        key_mode=KeyMode.SEALED,
        sealed_key=bytes(SEALED_KEY_BYTES),
    )
    job, digest = uuid.uuid7(), hashlib.sha256(b"").digest()

    async def insert(task: str, kind: str, target: str, **extra: Any) -> uuid.UUID:
        annotation_id = uuid.uuid7()
        async with sessionmaker() as db:
            project = await db.get_one(Project, lab.data.ring.setup.id)
            await insert_processor_result(
                db,
                project,
                annotation_id=annotation_id,
                processor="threshold",
                processor_version="1.2.0",
                job_id=job,
                parameters_hash=digest,
                method=Method.AUTOMATIC,
                task_ref=f"{task}@2",
                type_=TYPES[task],
                target=Target.model_validate({"kind": kind, "id": target}),
                payload=extra.pop("payload", sealed),
                assets=[],
                **extra,
            )
            await db.commit()
        return annotation_id

    proposal_id = await insert("finding", "series", ct.series[0])
    proposal = (await lab.admin.get(f"{lab.url}/annotations/{proposal_id}")).json()
    assert proposal["status"] == "proposal"
    assert proposal["provenance"] == {
        "actor": {"kind": "processor", "id": "threshold", "version": "1.2.0"},
        "method": "automatic",
        "job": str(job),
        "parametersHash": digest.hex(),
    }
    assert proposal["payload"]["keyMode"] == "sealed"
    assert list(contracts.validator(ENVELOPE).iter_errors(envelope(proposal))) == []
    taken_id = await insert("auto", "series", mri.series[0])
    taken = (await lab.admin.get(f"{lab.url}/annotations/{taken_id}")).json()
    assert taken["status"] == "submitted"

    with pytest.raises(ProblemError) as twice:
        await insert("finding", "series", ct.series[0])
    assert twice.value.slug == "annotation-exists"
    derived = Payload(enc=os.urandom(64), epoch=1)
    with pytest.raises(ProblemError) as unsealed:
        await insert("lesion", "series", ct.series[0], payload=derived)
    assert unsealed.value.slug == "invalid-key-mode"

    # A human corrects the proposal into their own annotation: a reading, not a correction.
    edited = await lab.annotate(
        lab.annotator.http,
        "finding",
        "series",
        ct.series[0],
        provenance={"method": "semi-automatic", "derivedFrom": [str(proposal_id)]},
    )
    assert edited["provenance"]["derivedFrom"] == [str(proposal_id)]
    assert edited["correction"] is False
    assert list(contracts.validator(ENVELOPE).iter_errors(envelope(edited))) == []
    unknown = await lab.create(
        lab.other.http,
        "finding",
        "series",
        ct.series[0],
        provenance={"derivedFrom": [str(uuid.uuid7())]},
    )
    assert (unknown.status_code, problem_type(unknown)) == (422, "unknown-annotation")
    untouched = (await lab.admin.get(f"{lab.url}/annotations/{proposal_id}")).json()
    assert untouched["status"] == "proposal"
    not_mine = await lab.revise(lab.annotator.http, proposal)
    assert (not_mine.status_code, problem_type(not_mine)) == (403, "not-author")


# --- Derived assets ---------------------------------------------------------------------------


async def test_derived_assets(lab: Lab, sign_in: SignIn) -> None:
    tree, elsewhere = await lab.tree(), await lab.tree()
    http = lab.annotator.http
    source = await lab.asset(tree.series[0])

    # Annotators file derived assets; source uploads need `data.upload`.
    content = os.urandom(container_length(100))
    refused = await http.post(
        f"{lab.url}/assets", json={"assets": [asset_body(tree.series[0], content)]}
    )
    assert (refused.status_code, problem_type(refused)) == (403, "forbidden")
    mixed = await http.post(
        f"{lab.url}/assets",
        json={
            "assets": [
                asset_body(tree.series[0], content, role="derived"),
                asset_body(tree.series[0], content),
            ]
        },
    )
    assert (mixed.status_code, problem_type(mixed)) == (403, "forbidden")
    mask = await lab.asset(tree.series[0], role="derived", http=http)
    misplaced = await lab.asset(elsewhere.series[0], role="derived", http=http)
    viewer = await lab.data.ring.join(sign_in, role="viewer")
    complete = await viewer.http.post(f"{lab.url}/assets/{mask}/complete")
    assert (complete.status_code, problem_type(complete)) == (403, "forbidden")
    pending_body = asset_body(tree.series[0], content, role="derived")
    slot = await http.post(f"{lab.url}/assets", json={"assets": [pending_body]})
    assert slot.status_code == 201, slot.text

    # Left out of the series' counts and listings; reachable by ID.
    series = (await lab.admin.get(f"{lab.url}/series/{tree.series[0]}")).json()
    assert (series["assetCount"], series["totalBytes"]) == (1, container_length(100))
    listed = await lab.admin.get(f"{lab.url}/assets", params={"seriesId": tree.series[0]})
    assert [item["id"] for item in listed.json()["items"]] == [source]
    since = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    synced = await lab.admin.get(f"{lab.url}/assets", params={"updatedSince": since})
    assert {item["role"] for item in synced.json()["items"]} == {"source"}
    fetched = (await http.get(f"{lab.url}/assets/{mask}")).json()
    assert (fetched["role"], fetched["state"]) == ("derived", "complete")
    downloads = await http.post(f"{lab.url}/assets/downloads", json={"ids": [mask]})
    assert downloads.status_code == 200, downloads.text

    # Annotation bodies reference complete derived assets filed under their target.
    for bad in (source, misplaced, pending_body["id"], str(uuid.uuid7())):
        response = await lab.create(http, "mask", "series", tree.series[0], assets=[bad])
        assert (response.status_code, problem_type(response)) == (422, "invalid-asset"), bad
        assert response.json()["errors"][0]["pointer"] == "/body/assets/0"
    on_patient = await lab.create(http, "grade", "patient", tree.patient, assets=[mask])
    assert problem_type(on_patient) == "invalid-asset"
    labelmap = await lab.annotate(http, "mask", "series", tree.series[0], assets=[mask])
    assert labelmap["assets"] == [mask]
    revised = await lab.revise(http, labelmap, assets=[])
    assert revised.json()["assets"] == []

    # Annotations on a source asset; deleting a derived asset changes no count.
    on_asset = await lab.annotate(http, "slice", "asset", source)
    assert (on_asset["assetId"], on_asset["seriesId"]) == (source, tree.series[0])
    on_mask = await lab.create(http, "slice", "asset", mask)
    assert problem_type(on_mask) == "unknown-target"
    # The first revision still names the mask: it stays; an unreferenced one goes.
    in_use = await http.delete(f"{lab.url}/assets/{mask}")
    assert (in_use.status_code, problem_type(in_use)) == (409, "asset-in-use")
    spare = await lab.asset(tree.series[0], role="derived", http=http)
    assert (await http.delete(f"{lab.url}/assets/{spare}")).status_code == 204
    counted = (await lab.admin.get(f"{lab.url}/series/{tree.series[0]}")).json()
    assert counted["assetCount"] == 1
    source_delete = await http.delete(f"{lab.url}/assets/{source}")
    assert (source_delete.status_code, problem_type(source_delete)) == (403, "forbidden")
    assert (await lab.admin.delete(f"{lab.url}/assets/{source}")).status_code == 204
    gone = await lab.admin.get(f"{lab.url}/annotations/{on_asset['id']}")
    assert gone.status_code == 404


async def test_series_name_a_manifest_entry_and_its_plugin(lab: Lab) -> None:
    patient = await lab.data.patient()
    study = await lab.data.post(
        "/studies", {"id": str(uuid.uuid7()), "patientId": patient, "ordinal": 0, "encMeta": meta()}
    )
    body = {
        "id": str(uuid.uuid7()),
        "studyId": study["id"],
        "modality": "ct",
        "plugin": "ygg.volume@1",
        "encMeta": meta(),
    }
    for changes, slug, pointer in (
        ({"modality": "us"}, "unknown-modality", "/body/modality"),
        ({"plugin": "ygg.image2d@1"}, "plugin-mismatch", "/body/plugin"),
    ):
        response = await lab.admin.post(f"{lab.url}/series", json={**body, **changes})
        assert (response.status_code, problem_type(response)) == (422, slug)
        assert response.json()["errors"][0]["pointer"] == pointer
    assert (await lab.admin.post(f"{lab.url}/series", json=body)).status_code == 201


# --- Progress and queue -----------------------------------------------------------------------


async def test_progress_counts(lab: Lab) -> None:
    one, two = await lab.tree(), await lab.tree(site=1)
    await lab.tree(modality="mri")
    first = await lab.annotate(lab.annotator.http, "finding", "series", one.series[0])
    await lab.status(lab.annotator.http, first, "submitted")
    await lab.annotate(lab.other.http, "finding", "series", one.series[0], status="submitted")
    await lab.annotate(lab.annotator.http, "finding", "series", two.series[0])
    await lab.annotate(lab.annotator.http, "grade", "patient", one.patient, status="submitted")

    progress = (await lab.annotator.http.get(f"{lab.url}/annotations/progress")).json()
    assert progress["manifestVersion"] == 2
    by_task = {task["task"]: task for task in progress["tasks"]}
    assert list(by_task) == [task["id"] for task in TASKS]
    finding = by_task["finding"]
    assert (finding["level"], finding["required"], finding["readers"]) == ("series", True, 2)
    assert (finding["targets"], finding["completed"]) == (2, 1)
    assert finding["byStatus"] == {
        "draft": 1,
        "submitted": 2,
        "proposal": 0,
    }
    assert (finding["mine"]["draft"], finding["mine"]["submitted"]) == (1, 1)
    grade = by_task["grade"]
    assert (grade["targets"], grade["completed"], grade["byStatus"]["submitted"]) == (3, 1, 1)
    assert (by_task["visit"]["targets"], by_task["auto"]["targets"]) == (3, 1)
    assert (by_task["slice"]["targets"], by_task["lesion-type"]["targets"]) == (0, 0)
    assert by_task["mask"]["byStatus"]["draft"] == 0

    viewer_like = (await lab.scoped.http.get(f"{lab.url}/annotations/progress")).json()
    scoped = {task["task"]: task for task in viewer_like["tasks"]}["finding"]
    assert (scoped["targets"], scoped["byStatus"]["draft"], scoped["mine"]["draft"]) == (1, 1, 0)


async def test_next_item_queue(lab: Lab) -> None:
    first = await lab.tree(studies=2)
    second = await lab.tree()
    asset = await lab.asset(first.series[0])
    http = lab.annotator.http

    async def next_item(member: Member | None = None, after: str | None = None) -> Any:
        params = {"after": after} if after else {}
        response = await (member.http if member else http).get(
            f"{lab.url}/annotations/next", params=params
        )
        assert response.status_code == 200, response.text
        return response.json()["item"]

    # Queue order: the patient, then each study with its series and their assets.
    expected = [
        ("patient", first.patient, ["grade"]),
        ("study", first.studies[0], ["visit"]),
        ("series", first.series[0], ["finding"]),
        ("asset", asset, ["slice"]),
        ("study", first.studies[1], ["visit"]),
        ("series", first.series[1], ["finding"]),
        ("patient", second.patient, ["grade"]),
        ("study", second.studies[0], ["visit"]),
        ("series", second.series[0], ["finding"]),
    ]
    items, after = [], None
    while (item := await next_item(after=after)) is not None:
        items.append(item)
        after = item["after"]
    seen = [(item["target"]["kind"], item["target"]["id"], item["tasks"]) for item in items]
    assert seen == expected
    assert (items[0]["patientId"], items[0]["studyId"], items[0]["seriesId"]) == (
        first.patient,
        None,
        None,
    )
    assert (items[3]["studyId"], items[3]["seriesId"], items[3]["assetId"]) == (
        first.studies[0],
        first.series[0],
        asset,
    )

    # Annotating moves the queue on; drafts count as the caller's.
    await lab.annotate(http, "grade", "patient", first.patient)
    assert (await next_item())["target"]["id"] == first.studies[0]

    # A task needing two readers leaves the queue of others once two have read it.
    await lab.annotate(lab.other.http, "finding", "series", second.series[0])
    await lab.annotate(lab.third.http, "finding", "series", second.series[0])
    remaining = []
    after = None
    while (item := await next_item(after=after)) is not None:
        remaining.append(item["target"]["id"])
        after = item["after"]
    assert second.series[0] not in remaining and first.series[0] in remaining

    # The queue stays in the caller's site; the show-if task never shows up.
    scoped_tree = await lab.tree(site=1)
    item = await next_item(lab.scoped)
    assert item["target"]["id"] == scoped_tree.patient
    assert all("note" not in entry[2] for entry in seen)
    bad = await http.get(f"{lab.url}/annotations/next", params={"after": "nonsense"})
    assert (bad.status_code, problem_type(bad)) == (422, "invalid-cursor")


async def test_next_item_skips_incomplete_uploads(lab: Lab) -> None:
    """A series whose upload stopped short (fewer complete assets than it expects) is marked
    and left out of the queue, its images too, until its last asset is complete."""
    tree = await lab.tree(expected=2)
    series = tree.series[0]
    first = await lab.asset(series)
    stored = (await lab.admin.get(f"{lab.url}/series/{series}")).json()
    assert (stored["assetCount"], stored["expectedAssets"]) == (1, 2)

    async def queued() -> list[str]:
        found: list[str] = []
        after: str | None = None
        while True:
            params: dict[str, str] = {"after": after} if after else {}
            response = await lab.annotator.http.get(f"{lab.url}/annotations/next", params=params)
            assert response.status_code == 200, response.text
            if (item := response.json()["item"]) is None:
                return found
            found.append(item["target"]["id"])
            after = item["after"]

    assert {series, first}.isdisjoint(await queued())
    assert tree.patient in await queued()
    second = await lab.asset(series)
    assert {series, first, second} <= set(await queued())

    # Deleting an image lowers what the series expects: it stays complete.
    deleted = await lab.admin.delete(f"{lab.url}/assets/{second}")
    assert deleted.status_code in (200, 204), deleted.text
    stored = (await lab.admin.get(f"{lab.url}/series/{series}")).json()
    assert (stored["assetCount"], stored["expectedAssets"]) == (1, 1)
    assert series in await queued()


async def test_an_upload_lowers_what_its_series_expects(lab: Lab) -> None:
    """Byte-identical files of one series are stored once: the uploader lowers the count."""
    tree = await lab.tree(expected=3)
    series = tree.series[0]
    await lab.asset(series)
    url = f"{lab.url}/series/{series}"
    raised = await lab.admin.patch(url, json={"expectedAssets": 4})
    assert (raised.status_code, problem_type(raised)) == (422, "expected-assets")
    lowered = await lab.admin.patch(url, json={"expectedAssets": 1})
    assert lowered.status_code == 200, lowered.text
    assert (lowered.json()["assetCount"], lowered.json()["expectedAssets"]) == (1, 1)


async def test_next_item_offers_optional_work_once_required_is_done(lab: Lab) -> None:
    tree = await lab.tree()
    http = lab.annotator.http

    async def next_item(after: str | None = None, optional: bool = True) -> Any:
        params: dict[str, str] = {"optional": "true"} if optional else {}
        if after:
            params["after"] = after
        response = await http.get(f"{lab.url}/annotations/next", params=params)
        assert response.status_code == 200, response.text
        return response.json()["item"]

    # Required work comes first, and says nothing of being optional.
    first = await next_item()
    assert (first["target"]["id"], first["tasks"]) == (tree.patient, ["grade"])
    assert "optional" not in first
    await lab.annotate(http, "grade", "patient", tree.patient)
    await lab.annotate(http, "visit", "study", tree.studies[0])
    await lab.annotate(http, "finding", "series", tree.series[0])
    assert await next_item(optional=False) is None

    # Then the series' optional tasks (not the MRI-only one, not the region-level one).
    item = await next_item()
    assert (item["target"]["id"], item["tasks"], item["optional"]) == (
        tree.series[0],
        ["lesion", "mask"],
        True,
    )
    assert await next_item(item["after"]) is None
    await lab.annotate(http, "lesion", "series", tree.series[0])
    assert (await next_item())["tasks"] == ["mask"]

    # A required item appearing later still comes first.
    later = await lab.tree()
    assert (await next_item(item["after"]))["target"]["id"] == later.patient


async def test_work_status(lab: Lab) -> None:
    tree = await lab.tree()
    other_site = await lab.tree(site=1)
    http = lab.annotator.http

    async def work(member: Member) -> dict[tuple[str, str], dict[str, Any]]:
        response = await member.http.get(f"{lab.url}/annotations/work")
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["truncated"] is False
        return {(item["task"], item["target"]["id"]): item for item in body["items"]}

    # Nothing done: the queue's open work, placed in the hierarchy.
    before = await work(lab.annotator)
    assert before[("grade", tree.patient)]["status"] == "todo"
    finding = before[("finding", tree.series[0])]
    assert (finding["status"], finding["patientId"], finding["studyId"], finding["seriesId"]) == (
        "todo",
        tree.patient,
        tree.studies[0],
        tree.series[0],
    )
    assert "assigned" not in finding

    # The caller's own annotations: a draft, a submitted answer.
    await lab.annotate(http, "grade", "patient", tree.patient)
    await lab.annotate(http, "visit", "study", tree.studies[0], status="submitted")
    after = await work(lab.annotator)
    assert after[("grade", tree.patient)]["status"] == "draft"
    assert after[("visit", tree.studies[0])]["status"] == "submitted"
    assert after[("finding", tree.series[0])]["status"] == "todo"

    # Others' work never shows as theirs: another reader's answer is not listed for the caller,
    # and the other reader sees only their own.
    await lab.annotate(lab.other.http, "finding", "series", tree.series[0], status="submitted")
    mine = await work(lab.annotator)
    assert mine[("finding", tree.series[0])]["status"] == "todo"
    theirs = await work(lab.other)
    assert theirs[("finding", tree.series[0])]["status"] == "submitted"

    # The caller's site only.
    scoped = await work(lab.scoped)
    assert {key[1] for key in scoped} >= {other_site.patient}
    assert tree.patient not in {key[1] for key in scoped}


async def test_region_tasks_in_queue_and_progress(
    lab: Lab, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    """A required region-level task is open work on each of the reader's own shapes that lacks
    its answer; progress counts members' shapes and their answered ones."""
    # Only the region task is required, so the queue holds nothing else.
    region_only = [{**task, "required": task["id"] == "lesion-type"} for task in TASKS]
    published = await lab.publish(3, region_only)
    assert published.status_code == 201, published.text
    first, second = await lab.tree(), await lab.tree()
    http = lab.annotator.http

    async def next_item(member: Member, after: str | None = None) -> Any:
        params = {"after": after} if after else {}
        response = await member.http.get(f"{lab.url}/annotations/next", params=params)
        assert response.status_code == 200, response.text
        return response.json()["item"]

    async def region(task: str = "lesion-type") -> Any:
        progress = (await http.get(f"{lab.url}/annotations/progress")).json()
        return {entry["task"]: entry for entry in progress["tasks"]}[task]

    assert await next_item(lab.annotator) is None
    # Boxes of the reader's on the second series, then the first; another reader's on the first.
    later = await lab.annotate(http, "lesion", "series", second.series[0], version=3)
    box = await lab.annotate(http, "lesion", "series", first.series[0], version=3)
    theirs = await lab.annotate(lab.other.http, "lesion", "series", first.series[0], version=3)
    item = await next_item(lab.annotator)
    assert (item["target"], item["tasks"]) == (
        {"kind": "series", "id": first.series[0]},
        ["lesion-type"],
    )
    assert (item["patientId"], item["studyId"], item["seriesId"], item["assetId"]) == (
        first.patient,
        first.studies[0],
        first.series[0],
        None,
    )
    following = await next_item(lab.annotator, item["after"])
    assert following["target"]["id"] == second.series[0]
    assert await next_item(lab.annotator, following["after"]) is None
    assert await next_item(lab.third) is None
    assert (await next_item(lab.other))["target"]["id"] == first.series[0]
    assert ((await region())["targets"], (await region())["completed"]) == (3, 0)

    # Answered (a draft counts as the reader's), the box leaves the queue; submitted, it completes.
    answer = await lab.annotate(http, "lesion-type", "annotation", box["id"], version=3)
    assert (await next_item(lab.annotator))["target"]["id"] == second.series[0]
    await lab.status(http, answer, "submitted")
    await lab.annotate(
        http, "lesion-type", "annotation", later["id"], version=3, status="submitted"
    )
    assert await next_item(lab.annotator) is None
    assert ((await region())["targets"], (await region())["completed"]) == (3, 2)

    # A processor's answer on another reader's box neither completes it nor counts as a target.
    async with sessionmaker() as db:
        project = await db.get_one(Project, lab.data.ring.setup.id)
        await insert_processor_result(
            db,
            project,
            annotation_id=uuid.uuid7(),
            processor="threshold",
            processor_version="1.0.0",
            job_id=uuid.uuid7(),
            parameters_hash=bytes(32),
            method=Method.AUTOMATIC,
            task_ref="lesion-type@3",
            type_=TYPES["lesion-type"],
            target=Target.model_validate({"kind": "annotation", "id": theirs["id"]}),
            payload=Payload(
                enc=os.urandom(64),
                epoch=1,
                key_mode=KeyMode.SEALED,
                sealed_key=bytes(SEALED_KEY_BYTES),
            ),
            assets=[],
        )
        await db.commit()
    assert ((await region())["targets"], (await region())["completed"]) == (3, 2)
    assert (await region())["byStatus"]["proposal"] == 1
    # Deleting a box deletes its answer: neither counts any more.
    await http.delete(f"{lab.url}/annotations/{box['id']}")
    assert ((await region())["targets"], (await region())["completed"]) == (2, 1)


# --- Manifest edits ---------------------------------------------------------------------------


async def test_orphan_blocking(lab: Lab) -> None:
    tree = await lab.tree()
    box = await lab.annotate(lab.annotator.http, "lesion", "series", tree.series[0])
    without = [task for task in TASKS if task["id"] not in ("lesion", "lesion-type")]
    removed = await lab.publish(3, without)
    assert (removed.status_code, problem_type(removed)) == (422, "manifest-invalid")
    assert [(e["pointer"], e["code"]) for e in removed.json()["errors"]] == [
        ("/manifest/tasks", "orphan")
    ]

    lesion_index = next(i for i, task in enumerate(TASKS) if task["id"] == "lesion")
    retyped = [
        {**task, "type": "ygg.geometry.polygon@1"} if task["id"] == "lesion" else task
        for task in TASKS
    ]
    changed = await lab.publish(3, retyped)
    assert [(e["pointer"], e["code"]) for e in changed.json()["errors"]] == [
        (f"/manifest/tasks/{lesion_index}/type", "orphan")
    ]

    # Unused tasks go, and options change: bodies are encrypted, so clients check those.
    edited = [
        {
            **task,
            "config": {"options": [{"id": "normal", "name": "Normal"}, {"id": "x", "name": "X"}]},
        }
        if task["id"] == "finding"
        else task
        for task in TASKS
        if task["id"] != "mask"
    ]
    published = await lab.publish(3, edited)
    assert published.status_code == 201, published.text
    stale = await lab.create(lab.annotator.http, "mask", "series", tree.series[0])
    assert (stale.status_code, problem_type(stale)) == (422, "unknown-task")

    # Once the annotations are gone, the task can go too.
    await lab.annotator.http.delete(f"{lab.url}/annotations/{box['id']}")
    remaining = [task for task in edited if task["id"] not in ("lesion", "lesion-type")]
    removed_again = await lab.publish(4, remaining)
    assert removed_again.status_code == 201, removed_again.text


async def test_members_sign_their_revisions(lab: Lab) -> None:
    """YGG1 1.7 §6.5: a member's revision carries their annotation signature, which the
    server verifies against the log before it stores the revision, and returns."""
    tree = await lab.tree()
    http = lab.annotator.http
    url = f"{lab.url}/annotations"
    body = lab.body("finding", "series", tree.series[0])

    unsigned = await http.post(url, json=body)
    assert (unsigned.status_code, problem_type(unsigned)) == (422, "signature-required")
    # Signed by another member, or over another target: refused.
    others = lab.signed_body(lab.other.http, body)
    by_other = await http.post(url, json=others)
    assert (by_other.status_code, problem_type(by_other)) == (422, "invalid-signature")
    elsewhere = lab.sign(
        http,
        body["payload"],
        annotation_id=body["id"],
        revision=1,
        target={"kind": "series", "id": tree.series[0]},
        task="finding@1",
    )
    moved = await http.post(url, json={**body, "payload": elsewhere})
    assert (moved.status_code, problem_type(moved)) == (422, "invalid-signature")

    signed = lab.signed_body(http, body)
    created = await http.post(url, json=signed)
    assert created.status_code == 201, created.text
    annotation = created.json()
    assert annotation["payload"]["signedBy"] == signed["payload"]["signedBy"]
    assert annotation["payload"]["signedBy"]["user"] == str(lab.annotator.id)

    # Revisions too; the stored signature comes back with each.
    refused = await http.post(
        f"{url}/{annotation['id']}/revisions",
        json={"revision": 2, "task": "finding@2", "payload": payload()},
    )
    assert (refused.status_code, problem_type(refused)) == (422, "signature-required")
    revised = await lab.revise(http, annotation)
    assert revised.status_code == 201, revised.text
    revisions = (await lab.admin.get(f"{url}/{annotation['id']}/revisions")).json()
    assert [r["payload"]["signedBy"]["user"] for r in revisions] == [str(lab.annotator.id)] * 2
