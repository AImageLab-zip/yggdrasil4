"""Annotation migration on manifest edits (WP-95): a version archives or migrates the
annotations and patients' answers that use what it removes, in the publishing transaction."""

import hashlib
import os
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import (  # noqa: F401
    ENVELOPE,
    TASKS,
    TYPES,
    Lab,
    envelope,
    lab,
    manifest_text,
    payload,
)
from test_data import data, meta  # noqa: F401 (a fixture)
from test_manifests import publication
from test_projects import problem_type

from ygg_api import contracts
from ygg_api.annotations.migration import surveyed_digest
from ygg_api.annotations.models import Method
from ygg_api.annotations.service import Payload, Target, insert_processor_result
from ygg_api.data.models import KeyMode
from ygg_api.instance.retention import purge_tombstones
from ygg_api.projects.models import Project
from yggdrasil_processor.crypto import SEALED_KEY_BYTES


async def publish(
    at: Lab, version: int, tasks: list[dict[str, Any]], migration: dict[str, Any] | None = None
) -> httpx2.Response:
    body = publication(at.data.ring.setup, manifest_text(version, tasks))
    if migration is not None:
        body["migration"] = migration
    response = await at.admin.post(f"{at.url}/manifests", json=body)
    if response.status_code != 201:
        await at.data.ring.resync()
    return response


def without(task_id: str) -> list[dict[str, Any]]:
    return [task for task in TASKS if task["id"] != task_id]


def renamed_options() -> list[dict[str, Any]]:
    """`grade` with `hgg` renamed `high`."""
    return [
        {**task, "config": {"options": [{"id": "lgg", "name": "LGG"}, {"id": "high", "name": "H"}]}}
        if task["id"] == "grade"
        else task
        for task in TASKS
    ]


async def actions(at: Lab) -> list[str]:
    return [event["action"] for event in (await at.admin.get(f"{at.url}/audit")).json()]


async def test_archive_unblocks_a_removed_task(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    tree = await lab.tree()
    box = await lab.annotate(lab.annotator.http, "lesion", "series", tree.series[0])
    region = await lab.annotate(lab.annotator.http, "lesion-type", "annotation", box["id"])
    tasks = [task for task in TASKS if task["id"] not in ("lesion", "lesion-type")]

    # Blocked without the archive, as before.
    blocked = await publish(lab, 3, tasks)
    assert (blocked.status_code, problem_type(blocked)) == (422, "manifest-invalid")
    unknown = await publish(lab, 3, tasks, {"archive": [str(uuid.uuid7())]})
    assert (unknown.status_code, problem_type(unknown)) == (422, "unknown-annotation")
    twice = await publish(lab, 3, tasks, {"archive": [box["id"], box["id"]]})
    assert twice.status_code == 422

    published = await publish(lab, 3, tasks, {"archive": [box["id"]]})
    assert published.status_code == 201, published.text

    # Archived: out of the live lists, in the archived list with the region annotation on it.
    live = (await lab.admin.get(f"{lab.url}/annotations")).json()["items"]
    assert [item["id"] for item in live] == []
    archived = (await lab.admin.get(f"{lab.url}/annotations", params={"archived": True})).json()
    by_id = {item["id"]: item for item in archived["items"]}
    assert set(by_id) == {box["id"], region["id"]}
    entry = by_id[box["id"]]
    assert entry["archived"]["manifestVersion"] == 3
    assert entry["deletedAt"] is not None and entry["task"] == "lesion@2"
    archived_envelope = envelope(entry) | {"archived": entry["archived"]}
    assert list(contracts.validator(ENVELOPE).iter_errors(archived_envelope)) == []
    gone = await lab.admin.get(f"{lab.url}/annotations/{box['id']}")
    assert gone.status_code == 404
    archive = ["annotation.archive", "annotation.archive", "manifest.publish"]
    assert (await actions(lab))[-3:] == archive

    # The purge keeps archived annotations; deleting the series makes them plain tombstones.
    async with sessionmaker() as db:
        await purge_tombstones(db, datetime.now(UTC) + timedelta(days=1))
        await db.commit()
    still = (await lab.admin.get(f"{lab.url}/annotations", params={"archived": True})).json()
    assert len(still["items"]) == 2
    deleted = await lab.admin.delete(f"{lab.url}/series/{tree.series[0]}")
    assert deleted.status_code == 204, deleted.text
    after = (await lab.admin.get(f"{lab.url}/annotations", params={"archived": True})).json()
    assert after["items"] == []


async def test_migrated_revisions(lab: Lab) -> None:  # noqa: F811
    tree = await lab.tree()
    grade = await lab.annotate(
        lab.annotator.http, "grade", "patient", tree.patient, status="submitted"
    )
    accepted = await lab.status(lab.reviewer.http, grade, "accepted")
    assert accepted.status_code == 200, accepted.text
    other_tree = await lab.tree()
    draft = await lab.annotate(lab.other.http, "grade", "patient", other_tree.patient)

    def migrated(annotation: dict[str, Any], body: dict[str, Any]) -> dict[str, Any]:
        """The admin's client signs the revision it migrates (YGG1 1.7 §6.5)."""
        return lab.sign(
            lab.admin,
            body,
            annotation_id=annotation["id"],
            revision=2,
            target=annotation["target"],
            task="grade@3",
            author=annotation["provenance"]["actor"]["id"],
        )

    new = migrated(grade, payload())
    migration = {
        "revisions": [
            {"id": grade["id"], "revision": 2, "payload": new},
            {"id": draft["id"], "revision": 2, "payload": migrated(draft, payload())},
        ]
    }
    unsigned = await publish(
        lab,
        3,
        renamed_options(),
        {"revisions": [{**migration["revisions"][0], "payload": {**new, "signedBy": None}}]},
    )
    assert (unsigned.status_code, problem_type(unsigned)) == (422, "signature-required")
    # The author's signature is not the migrating admin's.
    theirs = lab.sign(
        lab.annotator.http,
        payload(),
        annotation_id=grade["id"],
        revision=2,
        target=grade["target"],
        task="grade@3",
    )
    by_author = await publish(
        lab, 3, renamed_options(), {"revisions": [{**migration["revisions"][0], "payload": theirs}]}
    )
    assert (by_author.status_code, problem_type(by_author)) == (422, "invalid-signature")
    stale = await publish(
        lab, 3, renamed_options(), {"revisions": [{**migration["revisions"][0], "revision": 3}]}
    )
    assert (stale.status_code, problem_type(stale)) == (409, "revision-conflict")
    old_epoch = await publish(
        lab,
        3,
        renamed_options(),
        {"revisions": [{**migration["revisions"][0], "payload": payload(epoch=2)}]},
    )
    assert old_epoch.status_code in (409, 422), old_epoch.text
    first = await publish(lab, 1, renamed_options(), migration)
    assert first.status_code == 422

    published = await publish(lab, 3, renamed_options(), migration)
    assert published.status_code == 201, published.text

    got = (await lab.admin.get(f"{lab.url}/annotations/{grade['id']}")).json()
    assert (got["revision"], got["task"], got["status"]) == (2, "grade@3", "accepted")
    assert got["review"] is not None
    assert got["provenance"] == {
        "actor": {"kind": "user", "id": str(lab.annotator.id)},
        "method": "manual",
        "migratedBy": str(lab.data.ring.setup.admin_id),
    }
    assert got["payload"]["enc"] == new["enc"]
    assert got["payload"]["signedBy"]["user"] == str(lab.data.ring.setup.admin_id)
    assert list(contracts.validator(ENVELOPE).iter_errors(envelope(got))) == []
    revisions = (await lab.admin.get(f"{lab.url}/annotations/{grade['id']}/revisions")).json()
    assert [r["task"] for r in revisions] == ["grade@2", "grade@3"]
    assert "migratedBy" not in revisions[0]["provenance"]
    mine = (await lab.other.http.get(f"{lab.url}/annotations/{draft['id']}")).json()
    assert (mine["revision"], mine["status"]) == (2, "draft")
    # The author goes on revising from the migrated revision.
    again = await lab.revise(lab.other.http, mine, task="grade@3")
    assert again.status_code == 201, again.text
    migrate = ["annotation.migrate", "annotation.migrate", "manifest.publish"]
    assert (await actions(lab))[-4:-1] == migrate


async def test_processor_outputs_are_archived_not_migrated(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    tree = await lab.tree()
    annotation_id = uuid.uuid7()
    async with sessionmaker() as db:
        project = await db.get_one(Project, lab.data.ring.setup.id)
        await insert_processor_result(
            db,
            project,
            annotation_id=annotation_id,
            processor="threshold",
            processor_version="1.2.0",
            job_id=uuid.uuid7(),
            parameters_hash=hashlib.sha256(b"").digest(),
            method=Method.AUTOMATIC,
            task_ref="grade@2",
            type_=TYPES["grade"],
            target=Target.model_validate({"kind": "patient", "id": tree.patient}),
            payload=Payload(
                enc=os.urandom(64),
                epoch=1,
                key_mode=KeyMode.SEALED,
                sealed_key=bytes(SEALED_KEY_BYTES),
            ),
            assets=[],
        )
        await db.commit()
    refused = await publish(
        lab,
        3,
        renamed_options(),
        {"revisions": [{"id": str(annotation_id), "revision": 2, "payload": payload()}]},
    )
    assert (refused.status_code, problem_type(refused)) == (422, "migration-processor")
    archived = await publish(lab, 3, renamed_options(), {"archive": [str(annotation_id)]})
    assert archived.status_code == 201, archived.text


async def test_patients_answers(lab: Lab) -> None:  # noqa: F811
    patient = await lab.data.patient()
    stale = await publish(
        lab, 3, TASKS, {"patients": [{"id": patient, "encMeta": meta(revision=2)}]}
    )
    assert (stale.status_code, problem_type(stale)) == (409, "stale-revision")
    unknown = await publish(
        lab, 3, TASKS, {"patients": [{"id": str(uuid.uuid7()), "encMeta": meta(revision=1)}]}
    )
    assert (unknown.status_code, problem_type(unknown)) == (422, "unknown-patient")
    rewritten = meta(revision=1)
    published = await publish(
        lab, 3, renamed_options(), {"patients": [{"id": patient, "encMeta": rewritten}]}
    )
    assert published.status_code == 201, published.text
    row = (await lab.admin.get(f"{lab.url}/patients/{patient}")).json()
    assert (row["encMeta"]["enc"], row["encMeta"]["revision"]) == (rewritten["enc"], 1)
    assert (await actions(lab))[-2:] == ["patient.migrate", "manifest.publish"]


async def test_a_refused_publication_changes_nothing(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    tree = await lab.tree()
    box = await lab.annotate(lab.annotator.http, "lesion", "series", tree.series[0])
    grade = await lab.annotate(lab.annotator.http, "grade", "patient", tree.patient)
    # The archive applies, then a migrated revision is refused: both roll back.
    refused = await publish(
        lab,
        3,
        [task for task in renamed_options() if task["id"] not in ("lesion", "lesion-type")],
        {
            "archive": [box["id"]],
            "revisions": [{"id": grade["id"], "revision": 5, "payload": payload()}],
        },
    )
    assert refused.status_code == 409, refused.text
    live = (await lab.admin.get(f"{lab.url}/annotations")).json()["items"]
    assert {item["id"] for item in live} == {box["id"], grade["id"]}
    async with sessionmaker() as db:
        versions = await db.scalar(
            text("SELECT max(version) FROM manifest_versions WHERE project_id = :id"),
            {"id": lab.data.ring.setup.id},
        )
    assert versions == 2


async def test_a_stale_survey_is_refused(lab: Lab) -> None:  # noqa: F811
    """WP-107 (threat-model limit 12): the client states what it surveyed; an annotation of a
    surveyed task written after the survey makes the server refuse the version, so the option
    it uses is never orphaned silently."""
    tree = await lab.tree()
    first = await lab.annotate(lab.annotator.http, "grade", "patient", tree.patient)
    surveyed = {
        "tasks": ["grade"],
        "digest": surveyed_digest([(uuid.UUID(first["id"]), int(first["revision"]))]),
    }
    # Revised after the survey: its new body may use the option the version renames.
    revised = await lab.revise(lab.annotator.http, first)
    assert revised.status_code == 201, revised.text
    stale = await publish(lab, 3, renamed_options(), {"surveyed": surveyed})
    assert (stale.status_code, problem_type(stale)) == (409, "survey-stale")

    rows = (await lab.admin.get(f"{lab.url}/annotations", params={"task": "grade"})).json()
    fresh = {
        "tasks": ["grade"],
        "digest": surveyed_digest(
            [(uuid.UUID(item["id"]), int(item["revision"])) for item in rows["items"]]
        ),
    }
    published = await publish(lab, 3, renamed_options(), {"surveyed": fresh})
    assert published.status_code == 201, published.text


RELATION = "ygg.relation.link@1"
LINKS = {
    "id": "links",
    "name": "Same lesion",
    "type": RELATION,
    "level": "patient",
    "config": {"relations": [{"id": "same", "name": "Same lesion as"}]},
}


async def test_tasks_of_withdrawn_types_are_grandfathered(
    lab: Lab,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Relations were withdrawn (contracts 1.31.0). A project that published a relation task
    before keeps it in later versions; it cannot add one, and removing a used one still needs
    its annotations archived (rule 6)."""
    # Version 3 as published before the withdrawal, when the type was still built in.
    builtin = contracts.builtin_annotation_type
    monkeypatch.setattr(
        contracts, "builtin_annotation_type", lambda ref: ref == RELATION or builtin(ref)
    )
    before = await publish(lab, 3, [*TASKS, LINKS])
    assert before.status_code == 201, before.text
    monkeypatch.undo()
    assert not contracts.builtin_annotation_type(RELATION)

    tree = await lab.tree()
    body = {**lab.body("grade", "patient", tree.patient, version=3), "task": "links@3"}
    created = await lab.post(lab.annotator.http, {**body, "type": RELATION})
    assert created.status_code == 201, created.text
    link = created.json()

    # Kept with its type (its other members may change): version 4 publishes.
    kept = [*TASKS, {**LINKS, "name": "Same lesion (withdrawn)", "required": False}]
    published = await publish(lab, 4, kept)
    assert published.status_code == 201, published.text
    read = await lab.annotator.http.get(f"{lab.url}/annotations/{link['id']}")
    assert read.status_code == 200 and read.json()["type"] == RELATION

    # A new task of the withdrawn type, or a task retyped to it, is refused.
    added = await publish(lab, 5, [*kept, {**LINKS, "id": "links-2", "level": "study"}])
    assert (added.status_code, problem_type(added)) == (422, "manifest-invalid")
    assert [(e["pointer"], e["code"]) for e in added.json()["errors"]] == [
        (f"/manifest/tasks/{len(kept)}/type", "unknown-plugin")
    ]
    retyped = [
        {**LINKS, "id": "visit", "level": "study"} if task["id"] == "visit" else task
        for task in kept
    ]
    refused = await publish(lab, 5, retyped)
    assert refused.status_code == 422
    assert ("/manifest/tasks/1/type", "unknown-plugin") in [
        (e["pointer"], e["code"]) for e in refused.json()["errors"]
    ]

    # Removing it while annotations use it is an orphan, as for any task, until they are archived.
    orphaned = await publish(lab, 5, TASKS)
    assert [(e["pointer"], e["code"]) for e in orphaned.json()["errors"]] == [
        ("/manifest/tasks", "orphan")
    ]
    removed = await publish(lab, 5, TASKS, {"archive": [link["id"]]})
    assert removed.status_code == 201, removed.text
    archived = (await lab.admin.get(f"{lab.url}/annotations", params={"archived": True})).json()
    assert [(item["id"], item["type"]) for item in archived["items"]] == [(link["id"], RELATION)]

    # Once removed, it cannot come back.
    again = await publish(lab, 6, [*TASKS, LINKS])
    assert (again.status_code, problem_type(again)) == (422, "manifest-invalid")
