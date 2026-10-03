"""Manifest versions: schema and rule validation, signed records, exact bytes."""

import copy
import hashlib
import json
from pathlib import Path
from typing import Any

import pytest
from conftest import NewProject, ProjectSetup
from signing import Identity
from test_projects import problem_type

from ygg_api import contracts
from ygg_api.projects.manifests import rule_problems

REPOSITORY = Path(__file__).resolve().parents[3]
SPECS = REPOSITORY / "specs"
BRAIN = json.loads((SPECS / "templates/brain-tumour-mri.json").read_text(encoding="utf-8"))
# The spec §11 excerpt is schema-valid but names `ygg.mri@1`, which no built-in plugin provides.
SPEC_EXCERPT = SPECS / "fixtures/manifest/v1/valid/spec-11-excerpt.json"
VALID = [
    *sorted(SPECS.glob("templates/*.json")),
    *sorted(p for p in SPECS.glob("fixtures/manifest/v1/valid/*.json") if p != SPEC_EXCERPT),
    REPOSITORY / "scripts/seed/manifest.json",
]


def manifest(version: int = 1, **changes: Any) -> dict[str, Any]:
    document: dict[str, Any] = copy.deepcopy(BRAIN)
    document["manifestVersion"] = version
    document.update(changes)
    return document


def publication(
    setup: ProjectSetup,
    text: str,
    *,
    version: int | None = None,
    digest: bytes | None = None,
    identity: Identity | None = None,
    advance: bool = True,
) -> dict[str, Any]:
    record = setup.log.sign(
        identity or setup.identity,
        setup.admin_id,
        "manifest",
        advance=advance,
        version=version if version is not None else json.loads(text)["manifestVersion"],
        sha256=digest if digest is not None else hashlib.sha256(text.encode()).digest(),
    )
    return {"manifest": text, "record": record}


@pytest.mark.parametrize("path", VALID, ids=[str(p.relative_to(REPOSITORY)) for p in VALID])
def test_rules_accept_the_templates_the_seed_and_valid_fixtures(path: Path) -> None:
    document = json.loads(path.read_text(encoding="utf-8"))
    latest = document["manifestVersion"] - 1
    assert rule_problems(document, latest_version=latest, epoch=2**32 - 1) == []


def test_rules_reject_unknown_builtin_plugins() -> None:
    document = json.loads(SPEC_EXCERPT.read_text(encoding="utf-8"))
    found = {(p.pointer, p.code) for p in rule_problems(document, latest_version=2, epoch=1)}
    assert found == {("/manifest/modalities/0/plugin", "unknown-plugin")}


def test_builtin_descriptors_load_and_name_builtin_types() -> None:
    descriptors = contracts.modality_descriptors()
    assert sorted(descriptors) == ["ygg.forms@1", "ygg.image2d@1", "ygg.volume@1"]
    for descriptor in descriptors.values():
        assert all(contracts.builtin_annotation_type(t) for t in descriptor["annotationTypes"])
    assert not contracts.builtin_annotation_type("ygg.value.number@2")


def test_rule_3_plugin_ids() -> None:
    document = manifest()
    mri = document["modalities"][0]
    mri["formats"] = ["dicom", "png"]
    mri["deid"] = {"profile": "strip-metadata", "options": ["retain-patient-chars", "blur-faces"]}
    mri["layout"] = "single"
    mri["hangingProtocol"] = "mammo-4up"
    document["modalities"] += [
        {"id": "forms", "plugin": "ygg.forms@1", "layout": "single"},
        {"id": "photo", "plugin": "ygg.image2d@1", "deid": {"profile": "strip-metadata"}},
        {"id": "old", "plugin": "ygg.volume@2"},
        # Third-party plugins are left to their authors.
        {"id": "scope", "plugin": "org.example.scope@1", "formats": ["svs"], "layout": "x"},
    ]
    tasks = document["tasks"]
    tasks += [
        {
            "id": "form-seg",
            "name": "On a form",
            "type": "ygg.segmentation.labelmap@1",
            "level": "series",
            "modality": "forms",
            "config": {"labels": [{"id": "a", "name": "A", "color": "#000000"}]},
        },
        {
            "id": "form-region",
            "name": "Region of a form",
            "type": "ygg.value.text@1",
            "level": "region",
            "regionOf": "form-seg",
        },
        {"id": "future", "name": "Future", "type": "ygg.value.text@2", "level": "patient"},
        {
            "id": "ecog",
            "name": "ECOG",
            "type": "org.example.ecog@2",
            "level": "series",
            "modality": "mri",
        },
        {
            "id": "scope-note",
            "name": "Note",
            "type": "ygg.value.text@1",
            "level": "asset",
            "modality": "scope",
        },
        {
            "id": "photo-note",
            "name": "Note",
            "type": "ygg.value.text@1",
            "level": "asset",
            "modality": "photo",
        },
        {"id": "study-note", "name": "Note", "type": "ygg.value.text@1", "level": "study"},
    ]
    document["structure"]["clinicalForm"].append(
        {"id": "unknown", "name": "Unknown", "type": "ygg.value.date@1"}
    )

    found = {(p.pointer, p.code) for p in rule_problems(document, latest_version=0, epoch=1)}
    assert found == {
        ("/manifest/modalities/0/formats/1", "plugin-id"),
        ("/manifest/modalities/0/deid/profile", "plugin-id"),
        ("/manifest/modalities/0/deid/options/1", "plugin-id"),
        ("/manifest/modalities/0/layout", "plugin-id"),
        ("/manifest/modalities/0/hangingProtocol", "plugin-id"),
        ("/manifest/modalities/1/layout", "plugin-id"),
        ("/manifest/modalities/3/plugin", "unknown-plugin"),
        ("/manifest/tasks/2/type", "plugin-id"),
        ("/manifest/tasks/3/type", "plugin-id"),
        ("/manifest/tasks/4/type", "unknown-plugin"),
        ("/manifest/structure/clinicalForm/2/type", "unknown-plugin"),
    }


def test_rules_beyond_json_schema() -> None:
    document = manifest(2)
    tasks = document["tasks"]
    tasks.append(dict(tasks[1]))  # Duplicate task ID "grade".
    tasks[0]["modality"] = "ct"
    tasks[0]["config"]["labels"].append({"id": "core", "name": "Again", "color": "#000000"})
    tasks.append(
        {
            "id": "sites",
            "name": "Sites",
            "type": "ygg.classification.multi@1",
            "level": "patient",
            "config": {
                "options": [{"id": "a", "name": "A"}, {"id": "b", "name": "B"}],
                "minSelected": 2,
                "maxSelected": 3,
            },
            "showIf": {"op": "eq", "ref": "sites", "value": "a"},
        }
    )
    tasks.append(
        {
            "id": "x",
            "name": "X",
            "type": "ygg.classification.boolean@1",
            "level": "patient",
            "showIf": {
                "op": "and",
                "args": [
                    {"op": "eq", "ref": "y", "value": True},
                    {"op": "not", "arg": {"op": "eq", "ref": "missing", "value": 1}},
                ],
            },
        }
    )
    tasks.append(
        {
            "id": "y",
            "name": "Y",
            "type": "ygg.classification.boolean@1",
            "level": "patient",
            "showIf": {"op": "eq", "ref": "x", "value": True},
        }
    )
    tasks.append(
        {
            "id": "region",
            "name": "Region grade",
            "type": "ygg.classification.boolean@1",
            "level": "region",
            "regionOf": "grade",
        }
    )
    structure = document["structure"]
    structure["clinicalForm"][0]["config"]["minimum"] = 200
    structure["requiredSeries"].append({"modality": "mri", "sequence": "DWI"})
    structure["requiredSeries"].append({"modality": "mri", "timepoints": ["surgery"]})
    structure["timepoints"].append({"id": "baseline", "name": "Twice"})
    document["guides"]["tasks"]["nope"] = "Text"
    document["processors"] = [
        {
            "id": "seg",
            "trigger": "manual",
            "access": "per-job",
            "outputs": [{"output": "mask", "task": "absent"}],
        }
    ]
    document["settings"]["ethicsReference"] = {"enc": "AAAA", "id": "x", "epoch": 3}

    found = {(p.pointer, p.code) for p in rule_problems(document, latest_version=0, epoch=2)}
    assert found == {
        ("/manifest/manifestVersion", "version"),
        ("/manifest/structure/timepoints/2/id", "duplicate-id"),
        ("/manifest/tasks/2/id", "duplicate-id"),
        ("/manifest/tasks/0/config/labels/3/id", "duplicate-id"),
        ("/manifest/tasks/3/config", "bounds"),
        ("/manifest/structure/clinicalForm/0/config", "bounds"),
        ("/manifest/tasks/0/modality", "unknown-ref"),
        ("/manifest/tasks/6/regionOf", "unknown-ref"),
        ("/manifest/structure/requiredSeries/4/sequence", "unknown-ref"),
        ("/manifest/structure/requiredSeries/5/timepoints/0", "unknown-ref"),
        ("/manifest/processors/0/outputs/0/task", "unknown-ref"),
        ("/manifest/guides/tasks/nope", "unknown-ref"),
        ("/manifest/tasks/3/showIf/ref", "show-if-self"),
        ("/manifest/tasks/4/showIf/args/1/arg/ref", "unknown-ref"),
        ("/manifest/tasks/4/showIf", "show-if-cycle"),
        ("/manifest/tasks/5/showIf", "show-if-cycle"),
        ("/manifest/settings/ethicsReference/epoch", "encrypted-epoch"),
    }


async def test_publish_versions_with_exact_bytes(new_project: NewProject) -> None:
    setup = await new_project()
    # Odd whitespace and non-ASCII text survive byte for byte.
    text = json.dumps(
        manifest(1, settings={"ethicsReference": "Comitato Etico — 2026/42"}), indent=3
    )
    text += "\n"
    published = await setup.admin.post(f"{setup.url}/manifests", json=publication(setup, text))
    assert published.status_code == 201, published.text
    info = published.json()
    assert info["version"] == 1 and info["logSeq"] == 2
    assert info["sha256"] == hashlib.sha256(text.encode()).hexdigest()
    assert info["signer"] == str(setup.admin_id)

    stored = (await setup.admin.get(f"{setup.url}/manifests/1")).json()
    assert stored["manifest"] == text
    assert (await setup.admin.get(f"{setup.url}/manifests/2")).status_code == 404
    assert (await setup.admin.get(setup.url)).json()["manifestVersion"] == 1

    second = json.dumps(manifest(2), separators=(",", ":"))
    assert (
        await setup.admin.post(f"{setup.url}/manifests", json=publication(setup, second))
    ).status_code == 201
    listed = (await setup.admin.get(f"{setup.url}/manifests")).json()
    assert [(m["version"], m["logSeq"]) for m in listed] == [(1, 2), (2, 3)]
    log = (await setup.admin.get(f"{setup.url}/log")).json()
    assert [entry["type"] for entry in log] == ["genesis", "manifest", "manifest"]
    assert [e["type"] for e in (await setup.admin.get(f"{setup.url}/log?after=2")).json()] == [
        "manifest"
    ]
    actions = [e["action"] for e in (await setup.admin.get(f"{setup.url}/audit")).json()]
    assert actions[-2:] == ["manifest.publish", "manifest.publish"]


async def test_schema_errors_carry_pointers_and_schema_paths(new_project: NewProject) -> None:
    setup = await new_project()
    document = manifest()
    del document["tasks"][0]["modality"]
    document["tasks"][1]["readers"] = 0
    response = await setup.admin.post(
        f"{setup.url}/manifests", json=publication(setup, json.dumps(document), advance=False)
    )
    assert response.status_code == 422 and problem_type(response) == "manifest-invalid"
    errors = {(e["pointer"], e["code"]): e["schemaPath"] for e in response.json()["errors"]}
    assert errors == {
        ("/manifest/tasks/0", "required"): "/properties/tasks/items/allOf/0/then/required",
        ("/manifest/tasks/1/readers", "minimum"): (
            "/properties/tasks/items/properties/readers/minimum"
        ),
    }
    # Nothing was appended.
    assert len((await setup.admin.get(f"{setup.url}/log")).json()) == 1


@pytest.mark.parametrize(
    "text",
    ['{"manifestVersion": 1, "manifestVersion": 1}', '{"manifestVersion": NaN}', "{]", "[1,"],
)
async def test_rejects_text_that_is_not_plain_json(new_project: NewProject, text: str) -> None:
    setup = await new_project()
    response = await setup.admin.post(
        f"{setup.url}/manifests", json=publication(setup, text, version=1, advance=False)
    )
    assert response.status_code == 422
    assert [(e["pointer"], e["code"]) for e in response.json()["errors"]] == [("/manifest", "json")]


async def test_rule_errors_are_problems(new_project: NewProject) -> None:
    setup = await new_project()
    document = manifest(1)
    document["tasks"][1]["id"] = "tumor-seg"
    text = json.dumps(document)
    url = f"{setup.url}/manifests"
    response = await setup.admin.post(url, json=publication(setup, text, advance=False))
    assert response.status_code == 422
    assert response.json()["errors"] == [
        {
            "pointer": "/manifest/tasks/1/id",
            "detail": "Duplicate task ID 'tumor-seg'.",
            "code": "duplicate-id",
        }
    ]
    # The refused record was not kept: the same seq is free for the next attempt.
    document["tasks"][1]["id"] = "grade"
    retry = publication(setup, json.dumps(document))
    assert (await setup.admin.post(url, json=retry)).status_code == 201


async def test_records_must_match_the_manifest(new_project: NewProject) -> None:
    setup = await new_project()
    text = json.dumps(manifest(1))
    url = f"{setup.url}/manifests"

    async def refused(body: dict[str, Any]) -> str:
        response = await setup.admin.post(url, json=body)
        assert response.status_code in (409, 422), response.text
        return problem_type(response)

    assert await refused(publication(setup, text, version=2, advance=False)) == "record-rejected"
    wrong_hash = publication(setup, text, digest=bytes(32), advance=False)
    assert await refused(wrong_hash) == "record-rejected"
    # Signed with a key that is not the admin's: the log refuses it.
    forged = publication(setup, text, identity=Identity(), advance=False)
    assert await refused(forged) == "record-signature"
    # Another signer field than the caller.
    other = publication(setup, text, advance=False)
    other["record"]["signer"] = "01900000-0000-7000-8000-000000000000"
    assert await refused(other) == "record-rejected"
    not_manifest = setup.log.sign(
        setup.identity, setup.admin_id, "epoch", advance=False, epoch=1, publicKey=bytes(32)
    )
    assert await refused({"manifest": text, "record": not_manifest}) == "record-rejected"

    # A record that does not continue the head is a conflict.
    stale = publication(setup, text, advance=False)
    assert (await setup.admin.post(url, json=publication(setup, text))).status_code == 201
    response = await setup.admin.post(url, json=stale)
    assert response.status_code == 409 and problem_type(response) == "log-conflict"


async def test_manifest_needs_a_genesis(new_project: NewProject) -> None:
    setup = await new_project(genesis=False)
    response = await setup.admin.post(
        f"{setup.url}/manifests", json=publication(setup, json.dumps(manifest(1)))
    )
    assert response.status_code == 422 and problem_type(response) == "record-rejected"
