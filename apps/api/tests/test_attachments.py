"""Ontology terms, relations and attachments (WP-84): the new types' tasks publish, and an
attachment's file is a derived asset filed under its target, a study or patient included."""

import os
import uuid
from typing import Any

import httpx2
from test_annotations import TASKS, Lab, lab, payload  # noqa: F401
from test_data import _bucket_configured, asset_body, container_length, data, upload  # noqa: F401
from test_projects import problem_type

ATTACH = {"type": "ygg.attachment.file@1", "config": {"mediaTypes": ["application/pdf"]}}
NEW_TASKS: list[dict[str, Any]] = [
    {"id": "report", "name": "Report", "level": "patient", **ATTACH},
    {"id": "visit-file", "name": "Visit file", "level": "study", **ATTACH},
    {"id": "series-file", "name": "Series file", "level": "series", "modality": "ct", **ATTACH},
    {
        "id": "finding-code",
        "name": "Finding code",
        "type": "ygg.ontology.term@1",
        "level": "series",
        "modality": "ct",
        "config": {
            "terms": [
                {
                    "id": "nodule",
                    "name": "Nodule",
                    "code": {"system": "http://snomed.info/sct", "code": "786838002"},
                }
            ]
        },
    },
    {
        "id": "same-lesion",
        "name": "Same lesion",
        "type": "ygg.relation.link@1",
        "level": "patient",
        "config": {
            "relations": [{"id": "same", "name": "Same lesion as", "symmetric": True}],
            "tasks": ["lesion"],
        },
    },
]
TYPES = {task["id"]: task["type"] for task in [*TASKS, *NEW_TASKS]}


async def publish(setup: Lab) -> None:
    published = await setup.publish(3, [*TASKS, *NEW_TASKS])
    assert published.status_code == 201, published.text


async def attachment(
    setup: Lab, http: httpx2.AsyncClient, **parent: str
) -> tuple[str, httpx2.Response]:
    """Reserves and uploads a derived asset under ``parent`` (``seriesId``, ``studyId`` or
    ``patientId``); returns its ID and the completion's response."""
    content = os.urandom(container_length(100))
    body = asset_body("", content, role="derived")
    del body["seriesId"]
    body.update(parent)
    slots = await http.post(f"{setup.url}/assets", json={"assets": [body]})
    assert slots.status_code == 201, slots.text
    await upload(slots.json()["slots"][0], content)
    return str(body["id"]), await http.post(f"{setup.url}/assets/{body['id']}/complete")


async def create(
    setup: Lab, http: httpx2.AsyncClient, task: str, kind: str, target: str, **extra: Any
) -> httpx2.Response:
    body = {
        "id": str(uuid.uuid7()),
        "task": f"{task}@3",
        "type": TYPES[task],
        "target": {"kind": kind, "id": target},
        "payload": payload(),
        **extra,
    }
    return await http.post(f"{setup.url}/annotations", json=body)


async def test_new_types_publish_and_annotate(lab: Lab) -> None:  # noqa: F811
    await publish(lab)
    tree = await lab.tree(studies=2)
    http = lab.annotator.http
    coded = await create(lab, http, "finding-code", "series", tree.series[0])
    assert coded.status_code == 201, coded.text
    related = await create(lab, http, "same-lesion", "patient", tree.patient)
    assert related.status_code == 201, related.text
    # A relation task links annotations of a patient or a study, not of a series.
    wrong = await create(lab, http, "same-lesion", "series", tree.series[0])
    assert (wrong.status_code, problem_type(wrong)) == (422, "task-mismatch")


async def test_relation_tasks_name_tasks(lab: Lab) -> None:  # noqa: F811
    broken = [*TASKS, {**NEW_TASKS[-1], "config": {**NEW_TASKS[-1]["config"], "tasks": ["x"]}}]
    response = await lab.publish(3, broken)
    assert (response.status_code, problem_type(response)) == (422, "manifest-invalid")
    errors = response.json()["errors"]
    assert {(e["pointer"], e["code"]) for e in errors} >= {
        (f"/manifest/tasks/{len(TASKS)}/config/tasks/0", "unknown-ref")
    }


async def test_attachments_filed_under_their_target(lab: Lab) -> None:  # noqa: F811
    await publish(lab)
    tree, elsewhere = await lab.tree(), await lab.tree()
    http = lab.annotator.http

    # A derived asset names exactly one parent; source assets need a series.
    content = os.urandom(container_length(100))
    for parents, role in (
        ({"studyId": tree.studies[0], "patientId": tree.patient}, "derived"),
        ({}, "derived"),
        ({"patientId": tree.patient}, "source"),
    ):
        body = {**asset_body("", content, role=role), "seriesId": None, **parents}
        refused = await lab.admin.post(f"{lab.url}/assets", json={"assets": [body]})
        assert refused.status_code == 422, (parents, role, refused.text)
    unknown = {**asset_body("", content, role="derived"), "seriesId": None}
    unknown["studyId"] = tree.patient  # A patient's ID is no study.
    response = await http.post(f"{lab.url}/assets", json={"assets": [unknown]})
    assert (response.status_code, problem_type(response)) == (422, "unknown-study")
    assert response.json()["errors"][0]["pointer"] == "/body/assets/0/studyId"

    on_patient, done = await attachment(lab, http, patientId=tree.patient)
    assert done.status_code == 200, done.text
    assert (done.json()["patientId"], done.json()["seriesId"]) == (tree.patient, None)
    on_study, done = await attachment(lab, http, studyId=tree.studies[0])
    assert done.json()["studyId"] == tree.studies[0]
    on_series, _ = await attachment(lab, http, seriesId=tree.series[0])
    other_patient, _ = await attachment(lab, http, patientId=elsewhere.patient)

    # Each annotation names only files filed under its own target.
    for task, kind, target, good, bad in (
        ("report", "patient", tree.patient, on_patient, [on_study, other_patient]),
        ("visit-file", "study", tree.studies[0], on_study, [on_patient, on_series]),
        ("series-file", "series", tree.series[0], on_series, [on_patient, on_study]),
    ):
        for wrong in bad:
            refused = await create(lab, http, task, kind, target, assets=[wrong])
            assert (refused.status_code, problem_type(refused)) == (422, "invalid-asset"), task
        made = await create(lab, http, task, kind, target, assets=[good])
        assert made.status_code == 201, made.text
        assert made.json()["assets"] == [good]
    downloads = await http.post(f"{lab.url}/assets/downloads", json={"ids": [on_patient]})
    assert downloads.status_code == 200, downloads.text

    # Deleting a study or a patient tombstones the files filed under it.
    assert (await lab.admin.delete(f"{lab.url}/studies/{tree.studies[0]}")).status_code == 204
    gone = await lab.admin.get(f"{lab.url}/assets/{on_study}")
    assert gone.status_code == 404
    assert (await lab.admin.get(f"{lab.url}/assets/{on_patient}")).status_code == 200
    assert (await lab.admin.delete(f"{lab.url}/patients/{tree.patient}")).status_code == 204
    assert (await lab.admin.get(f"{lab.url}/assets/{on_patient}")).status_code == 404
