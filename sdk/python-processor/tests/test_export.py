"""The export worker against the in-memory fake (`fake_export_api.py`), on every
supported Python: the streaming ZIP64 writer, the native layout, part assignment and recovery,
cancellation, lost leases, failures and the `worker` destination.

The real server runs the same flows in `apps/api/tests/test_export_worker.py`.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import os
import random
import shutil
import stat
import subprocess
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fake_api import b64, problem
from fake_export_api import EXPORT_DESCRIPTOR, FakeExportApi
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

from yggdrasil_processor.crypto import (
    BoundContext,
    Output,
    random_object_key,
    seal_bound_object,
    seal_key,
    sign_output,
    uuid7,
)
from yggdrasil_processor.export import ExportWorker, WorkerSettings, ZipStream, native
from yggdrasil_processor.export.cli import main as cli_main
from yggdrasil_processor.export.standard import STANDARD_FORMATS
from yggdrasil_processor.export.zipstream import ZipError

SPECS = Path(__file__).resolve().parents[3] / "specs"
RECEIPT = {
    "profile": {"id": "ps3.15-basic", "version": 1},
    "options": [],
    "tool": {"name": "@yggdrasil/deid", "version": "0.1.0"},
    "riskFlags": ["burned-in-annotation"],
}


def schema(schema_id: str) -> Draft202012Validator:
    schemas = {}
    for path in SPECS.rglob("*.schema.json"):
        if {"node_modules", "fixtures", "templates"} & set(path.relative_to(SPECS).parts):
            continue
        document = json.loads(path.read_text(encoding="utf-8"))
        schemas[document["$id"]] = document
    registry: Registry[Any] = Registry().with_resources(
        (key, Resource.from_contents(value)) for key, value in schemas.items()
    )
    return Draft202012Validator(schemas[schema_id], registry=registry)


@pytest.fixture(autouse=True)
def _no_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(random, "uniform", lambda a, b: 0.0)


def worker(fake: FakeExportApi, tmp_path: Path, **settings: Any) -> ExportWorker:
    http = httpx2.AsyncClient(transport=fake.transport(), base_url="https://api.test")
    settings.setdefault("chunk_bytes", 5 << 20)
    return ExportWorker(
        processor_id=fake.processor_id,
        token=fake.token,
        keys=fake.keys,
        descriptor=fake.descriptor,
        state_path=tmp_path / "trust.json",
        api=http,
        root=fake.root,
        wait=0,
        settings=WorkerSettings(**settings),
    )


def run_one(fake: FakeExportApi, tmp_path: Path, **settings: Any) -> ExportWorker:
    exporter = worker(fake, tmp_path, **settings)
    asyncio.run(exporter.run(max_exports=1))
    return exporter


def files_of(data: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert archive.testzip() is None
        return {name: archive.read(name) for name in archive.namelist()}


# --- The zip writer -----------------------------------------------------------------------------


def test_zip_stream_is_valid_reproducible_and_zip64() -> None:
    def build() -> bytes:
        out = io.BytesIO()
        stream = ZipStream(out.write, when=datetime(2026, 10, 8, 12, 30, tzinfo=timezone.utc))
        entry = stream.open("data/a/scan.dcm")
        for _ in range(3):
            entry.write(b"\x01" * 70_000)
        assert entry.close() == (210_000, hashlib.sha256(b"\x01" * 210_000).hexdigest())
        stream.add("annotations/t/ü.json", b'{"x": 1}' * 100)
        stream.add("empty.json", b"", compress=False)
        stream.finish()
        return out.getvalue()

    first = build()
    assert build() == first
    with zipfile.ZipFile(io.BytesIO(first)) as archive:
        assert archive.testzip() is None
        info = {i.filename: i for i in archive.infolist()}
        assert info["data/a/scan.dcm"].compress_type == zipfile.ZIP_STORED
        assert info["annotations/t/ü.json"].compress_type == zipfile.ZIP_DEFLATED
        assert info["data/a/scan.dcm"].date_time == (2026, 10, 8, 12, 30, 0)
        assert info["data/a/scan.dcm"].flag_bits & 0x08  # data descriptor
        assert info["data/a/scan.dcm"].extract_version == 45  # ZIP64
    # The ZIP64 end records are there whatever the size.
    assert b"PK\x06\x06" in first[-200:] and b"PK\x06\x07" in first[-200:]
    for bad in ("/abs", "a/../b", "a//b", "a\\b", ""):
        with pytest.raises(ZipError):
            ZipStream(io.BytesIO().write, when=datetime(2026, 1, 1)).open(bad)


def test_an_entry_over_4_gib(tmp_path: Path) -> None:
    """ZIP64 sizes and offsets past 32 bits: a 4 GiB + 1 MiB entry of zeros, written sparsely
    to disk, read back by zipfile (and unzip when installed). About half a minute."""
    if os.environ.get("YGG_SKIP_4GIB") == "1":
        pytest.skip("YGG_SKIP_4GIB=1")
    path = tmp_path / "big.zip"
    zero = bytes(1 << 24)
    with path.open("wb") as file:

        def out(data: bytes) -> None:
            if data.count(0) == len(data) and len(data) > 4096:
                file.seek(len(data), os.SEEK_CUR)  # a hole: nothing on disk
            else:
                file.write(data)

        stream = ZipStream(out, when=datetime(2026, 1, 1))
        stream.add("first.txt", b"before")
        entry = stream.open("zeros.bin")
        for _ in range((4 << 30) // len(zero) + 1):
            entry.write(zero)
        size, _ = entry.close()
        stream.add("last.txt", b"after")
        stream.finish()
        file.truncate()
    assert size == (4 << 30) + (1 << 24)
    with zipfile.ZipFile(path) as archive:
        info = archive.getinfo("zeros.bin")
        assert info.file_size == size and info.compress_size == size
        assert archive.read("last.txt") == b"after"
        assert archive.getinfo("last.txt").header_offset > 4 << 30
        with archive.open("zeros.bin") as member:
            member.seek(size - 4)
            assert member.read() == bytes(4)
    unzip = shutil.which("unzip")
    if unzip is not None:
        listed = subprocess.run(  # noqa: S603
            [unzip, "-l", str(path)], capture_output=True, text=True, check=True
        )
        assert str(size) in listed.stdout


# --- The native layout --------------------------------------------------------------------------


def test_parameters() -> None:
    validator = schema("urn:ygg:schema:export:parameters:1")
    for name in ("minimal", "full"):
        raw = json.loads((SPECS / f"fixtures/export/parameters-v1/valid/{name}.json").read_text())
        parsed = native.Parameters.parse(raw)
        assert parsed.formats[0] == "ygg-native"
        assert set(parsed.formats) <= native.SUPPORTED_FORMATS
    for path in (SPECS / "fixtures/export/parameters-v1/invalid").glob("*.json"):
        raw = json.loads(path.read_text())
        assert list(validator.iter_errors(raw))
        with pytest.raises(native.ParameterError):
            native.Parameters.parse(raw)
    with pytest.raises(native.ParameterError):
        native.Parameters.parse({"formats": ["ygg-native"], "extra": 1})


def test_names() -> None:
    names = native.Names("pseudonyms")
    names.add("patient", "p1", None, {"pseudonym": "P/01"})
    names.add("patient", "p2", None, {"pseudonym": "Twin"})
    names.add("patient", "p3", None, {"pseudonym": "Twin"})
    names.add("study", "s1", "p1", {"label": "baseline"})
    names.add("series", "e1", "s1", {"description": "patient.json"})
    names.add("series", "e2", "s9", {"description": "orphan"})
    names.finish()
    assert names.folder("p1") == "data/P_01"
    assert {names.folder("p2"), names.folder("p3")} == {"data/Twin_p2", "data/Twin_p3"}
    assert names.folder("e1") == "data/P_01/baseline/patient.json_"
    assert names.folder("e2") == "data/_unlisted/s9/orphan"
    assert names.folder("nothing") == "data/_unlisted/nothing"
    plain = native.Names("ids")
    plain.add("patient", "p1", None, {"pseudonym": "P-01"})
    plain.finish()
    assert plain.folder("p1") == "data/p1"


# --- The worker ---------------------------------------------------------------------------------


def project(fake: FakeExportApi) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Two patients with two DICOM assets each, and a labelmap with its mask on the first."""
    first = fake.series_with("P-1", [os.urandom(70_000), os.urandom(200)], RECEIPT)
    second = fake.series_with("P-2", [os.urandom(1000), os.urandom(3)])
    series = first[2]["id"]
    mask = fake.asset(series, b"mask-bytes")
    annotation = fake.annotation(
        "mask@3",
        {"kind": "series", "id": series},
        {
            "body": {
                "mask": {"asset": mask["id"], "encoding": "nifti+gzip"},
                "segments": [{"value": 1, "label": "foreground"}],
            },
            "selector": {"space": "voxel", "frameOfReference": "series"},
        },
    )
    return [*first, *second, mask, annotation], annotation


def test_card_counts_pixel_checks_from_either_client(tmp_path: Path) -> None:
    fake = FakeExportApi()
    unflagged = {**RECEIPT, "riskFlags": []}
    objects = [
        *fake.series_with("P-1", [os.urandom(10)], {**RECEIPT, "pixelCheck": {"client": "web"}}),
        *fake.series_with("P-2", [os.urandom(10)], {**RECEIPT, "pixelCheck": {"client": "cli"}}),
        *fake.series_with("P-3", [os.urandom(10)], RECEIPT),
        *fake.series_with("P-4", [os.urandom(10)], unflagged),
    ]
    export = fake.add_export(objects, {"formats": ["ygg-native"], "names": "pseudonyms"})
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "ready", fake.exports[export]
    (data,) = fake.parts[export].values()
    files = files_of(data)
    card = json.loads(files["dataset-card.json"])
    assert list(schema("urn:ygg:schema:export:dataset-card:1").iter_errors(card)) == []
    assert card["pixelCheck"] == {"flagged": 3, "checked": 2}
    # Profiles are grouped without risk flags or the confirmation.
    assert [p["series"] for p in card["deidentification"]] == [4]
    assert (
        "Pixels checked by a person before upload: 2 of 3 series"
        in files["dataset-card.md"].decode()
    )


def test_host_export(tmp_path: Path) -> None:
    fake = FakeExportApi()
    objects, annotation = project(fake)
    export = fake.add_export(objects, {"formats": ["ygg-native"], "names": "pseudonyms"})
    run_one(fake, tmp_path)
    state = fake.exports[export]
    assert state["status"] == "ready", state
    assert state["progress"] == state["totals"]
    (data,) = fake.parts[export].values()
    files = files_of(data)
    manifest = json.loads(files["manifest.json"])
    assert list(schema("urn:ygg:schema:export:manifest:1").iter_errors(manifest)) == []
    card = json.loads(files["dataset-card.json"])
    assert list(schema("urn:ygg:schema:export:dataset-card:1").iter_errors(card)) == []
    assert card["attribution"] == "Yggdrasil by AImageLab"
    assert card["deidentification"][0]["series"] == 1
    assert card["riskFlags"] == {"burned-in-annotation": 1}
    assert card["pixelCheck"] == {"flagged": 1, "checked": 0}
    listed = {entry["path"]: entry for entry in manifest["files"]}
    assert set(listed) | {"manifest.json"} == set(files)
    for path, entry in listed.items():
        assert entry["sha256"] == hashlib.sha256(files[path]).hexdigest()
    first_series = "data/P-1/baseline/CT"
    for obj in objects:
        if obj["kind"] == "asset" and obj["id"] in fake.plaintexts and "meta" in obj:
            folder = first_series if obj["parent"] == objects[2]["id"] else "data/P-2/baseline/CT"
            assert files[f"{folder}/{obj['id']}.dcm"] == fake.plaintexts[obj["id"]]
    mask_id = annotation["envelope"]["id"]
    document = json.loads(files[f"annotations/mask/{mask_id}.json"])
    mask_asset = document["body"]["value"]["mask"]["asset"]
    assert files[f"annotations/assets/{mask_asset}.nii.gz"] == b"mask-bytes"
    assert document["assets"] == [
        {"id": mask_asset, "path": f"annotations/assets/{mask_asset}.nii.gz"}
    ]
    assert document["target"]["source"] == first_series
    assert manifest["selection"]["counts"] == {
        "patients": 2,
        "studies": 2,
        "series": 2,
        "assets": 4,
        "annotations": 1,
        "derivedAssets": 1,
    }
    assert "project/manifest-v3.json" in files


def derived(fake: FakeExportApi, source: dict[str, Any], *, signed: bool = True) -> list[Any]:
    """A derived series of ``source`` (YGG1 1.8, architecture §39) and its picture, as a lease
    lists them: metadata signed as `entity-meta` by a processor of the log (the fake's own
    registration), under the key it sealed, which the grant replaces."""
    job = uuid7()
    meta = {
        "description": "MIP",
        "derivedFrom": {"series": source["id"], "processor": fake.processor_id, "job": job},
    }
    series = fake.entity("series", source["parent"], meta, modality="ygg.image2d@1")
    picture = fake.asset(
        series["id"],
        b"\x89PNG pixels",
        {"kind": "asset", "format": "png", "mediaType": "image/png"},
    )

    def written(obj: dict[str, Any], key: bytes) -> dict[str, Any]:
        sealed_key = seal_key(
            bytes(fake.epochs[1].public_key),
            key,
            purpose="object-key",
            subject_id=obj["id"],
            epoch=1,
        )
        seed = fake.keys.ed25519_seed if signed else random_object_key()
        output = Output(
            fake.processor_id,
            "entity-meta",
            obj["id"],
            1,
            sealed_key,
            base64.b64decode(obj["meta"]),
        )
        return {
            "processor": fake.processor_id,
            "signature": b64(sign_output(seed, fake.root, output)),
            "sealedKey": b64(sealed_key),
        }

    series["derivedFrom"] = source["id"]
    series["writtenBy"] = written(series, series["_key"])
    asset_key = picture["key"]["_key"]
    by = written(picture, asset_key)
    picture["writtenBy"] = {**by, "metaSignature": by["signature"], "signature": by["signature"]}
    return [series, picture]


def test_a_derived_series_exports_with_its_provenance(tmp_path: Path) -> None:
    fake = FakeExportApi()
    objects = fake.series_with("P-1", [os.urandom(100)])
    extra = derived(fake, objects[2])
    export = fake.add_export([*objects, *extra], {"formats": ["ygg-native"], "names": "ids"})
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "ready", fake.exports[export]
    (data,) = fake.parts[export].values()
    files = files_of(data)
    series, picture = extra
    (path,) = [p for p in files if p.endswith(f"{series['id']}/series.json")]
    document = json.loads(files[path])
    assert document["derivedFrom"] == {
        "series": objects[2]["id"],
        "processor": fake.processor_id,
        "job": document["meta"]["derivedFrom"]["job"],
    }
    assert files[path.replace("series.json", f"{picture['id']}.png")] == b"\x89PNG pixels"
    manifest = json.loads(files["manifest.json"])
    assert manifest["selection"]["counts"]["derivedSeries"] == 1
    assert json.loads(files["dataset-card.json"])["counts"]["derivedSeries"] == 1


def test_an_unsigned_derived_series_fails_the_export(tmp_path: Path) -> None:
    fake = FakeExportApi()
    objects = fake.series_with("P-1", [os.urandom(100)])
    export = fake.add_export(
        [*objects, *derived(fake, objects[2], signed=False)],
        {"formats": ["ygg-native"], "names": "ids"},
    )
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "failed"


def test_manifests_are_checked_against_the_log(tmp_path: Path) -> None:
    """Review finding G2-M6: the archive carries every manifest version its annotations name.
    Each is checked by the SHA-256 of its exact text against the log's `manifest` record: an
    older version with other task names is refused before anything is written."""
    for swapped in (False, True):
        fake = FakeExportApi()
        fake.manifests[2] = {"manifestVersion": 2, "tasks": [{"id": "mask", "name": "Old"}]}
        objects, _ = project(fake)
        objects[-1] = fake.annotation(
            "mask@2",
            objects[-1]["envelope"]["target"],
            {"body": {"segments": []}},
        )
        if swapped:

            def answer(body: dict[str, Any]) -> httpx2.Response:
                text = json.dumps({"manifestVersion": 2, "tasks": [{"id": "mask", "name": "X"}]})
                document = json.loads(text)
                return httpx2.Response(200, json={"version": 2, "document": document, "text": text})

            fake.hooks["manifests"] = answer
        export = fake.add_export(objects)
        (tmp_path / str(swapped)).mkdir()
        run_one(fake, tmp_path / str(swapped))
        state = fake.exports[export]
        if not swapped:
            assert state["status"] == "ready", state
            (data,) = fake.parts[export].values()
            files = files_of(data)
            assert json.loads(files["project/manifest-v2.json"]) == fake.manifests[2]
            continue
        assert state["status"] == "failed"
        message = fake.note(export, state["error"])["message"]
        assert "manifest version 2 is not the one the signed log publishes" in message
        assert "parts" not in fake.calls


def test_parts_are_cut_by_entries_and_kept_across_leases(tmp_path: Path) -> None:
    """Sixteen entries a part, three parts: part 1 is written last, and a part an earlier lease
    stored is only written again to check it; its upload is never repeated."""
    fake = FakeExportApi()
    fake.part_limits["partMaxEntries"] = 16
    objects = fake.series_with("P-1", [os.urandom(500) for _ in range(20)])
    export = fake.add_export(objects)
    exporter = worker(fake, tmp_path)
    original = exporter.api.complete_part

    class Killed(BaseException):
        pass

    async def die_after_first(*args: Any, **kwargs: Any) -> None:
        await original(*args, **kwargs)
        raise Killed

    exporter.api.complete_part = die_after_first  # type: ignore[method-assign]
    with pytest.raises(Killed):
        asyncio.run(exporter.run(max_exports=1))
    assert sorted(fake.parts[export]) == [2]
    kept = fake.parts[export][2]
    fake.requeue(export)
    calls = len(fake.calls)
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "ready"
    assert fake.parts[export][2] is kept
    later = fake.calls[calls:]
    uploads = [c for c in later if c == "parts"]
    assert len(uploads) == 2  # parts 3 and 1, one chunk each
    assert sorted(fake.parts[export]) == [1, 2, 3]
    files = {}
    for number, data in fake.parts[export].items():
        for name in files_of(data):
            files[name] = number
    manifest = json.loads(files_of(fake.parts[export][1])["manifest.json"])
    assert manifest["parts"] == 3
    assert {entry["path"]: entry["part"] for entry in manifest["files"]} == {
        name: part for name, part in files.items() if name != "manifest.json"
    }


def test_a_kept_part_that_differs_fails_the_export(tmp_path: Path) -> None:
    fake = FakeExportApi()
    fake.part_limits["partMaxEntries"] = 16
    export = fake.add_export(fake.series_with("P-1", [os.urandom(100) for _ in range(20)]))
    fake.parts[export] = {2: b"not what the worker writes"}
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "failed"
    message = fake.note(export, fake.exports[export]["error"])["message"]
    assert "part 2, stored under an earlier lease, does not come out the same" in message


def test_cancellation_aborts_the_open_part(tmp_path: Path) -> None:
    fake = FakeExportApi()
    export = fake.add_export(fake.series_with("P-1", [os.urandom(6 << 20) for _ in range(2)]))

    def cancel(body: dict[str, Any]) -> httpx2.Response | None:
        fake.exports[export]["status"] = "cancelled"
        return None

    fake.hooks["parts"] = cancel
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "cancelled"
    assert fake.exports[export]["error"] is None
    assert export not in fake.parts
    assert "fail" not in fake.calls


def test_a_lost_lease_drops_the_export(tmp_path: Path) -> None:
    fake = FakeExportApi()
    export = fake.add_export(fake.series_with("P-1", [os.urandom(100)]))
    fake.hooks["inputs"] = lambda body: problem(409, "lease-lost")
    run_one(fake, tmp_path)
    assert "fail" not in fake.calls
    assert fake.exports[export]["status"] == "running"


def test_a_grant_under_another_root_fails_before_any_upload(tmp_path: Path) -> None:
    fake = FakeExportApi()
    objects = fake.series_with("P-1", [os.urandom(100), os.urandom(100)])
    objects[-1]["key"] = fake.granted(objects[-1]["id"], os.urandom(32), root=os.urandom(32))
    export = fake.add_export(objects)
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "failed"
    message = fake.note(export, fake.exports[export]["error"])["message"]
    assert f"does not open for export {export} under this project's root" in message
    assert "parts" not in fake.calls


@pytest.mark.parametrize("same_id", [False, True])
def test_a_replayed_export_fails_unread(tmp_path: Path, same_id: bool) -> None:
    """Review finding G2-H2: the server queues an export to the institution's own storage
    (`worker`) again with the `host` destination, as a new export (its stored parameters and
    grants copied) or as the same one. Grants are bound to the export and the parameters to the
    export and its destination (YGG1 1.2), so nothing opens and nothing is uploaded."""
    fake = FakeExportApi()
    original = fake.add_export(fake.series_with("P-1", [b"scan"]), destination="worker")
    fake.export_queue.remove(original)
    replayed = fake.replay(original, destination="host", same_id=same_id)
    run_one(fake, tmp_path)
    assert fake.exports[replayed]["status"] == "failed"
    message = fake.note(replayed, fake.exports[replayed]["error"])["message"]
    assert f"the statement of export {replayed} does not verify" in message
    assert "parts" not in fake.calls and replayed not in fake.parts


@pytest.mark.parametrize("with_statement", ["admins", "none", "forged"])
def test_forged_parameters_do_not_redirect_an_export(tmp_path: Path, with_statement: str) -> None:
    """Review finding R1-H1: the operator, with public data only (the project ID, the root and
    the worker's public key), seals parameters of its own for the real export ID and the `host`
    destination under a key of its own, grants that key with `export-key-grant`, and requeues
    an institution's `worker` export to `host`. Every real grant still opens (they are bound to
    the export, not the destination), so before YGG1 1.3 the worker uploaded the plaintext to the
    host. The admin's statement names `worker` and the real parameters: kept, it no longer
    matches; dropped, or signed by a key the log does not make an admin's, the export fails
    unread."""
    fake = FakeExportApi()
    secret = b"PATIENT-SCAN-PLAINTEXT-" * 10
    export = fake.add_export(fake.series_with("P-1", [secret]), destination="worker")
    fake.export_queue.remove(export)
    parameters_id, key = uuid7(), random_object_key()
    forged = seal_bound_object(
        key,
        json.dumps({"formats": ["ygg-native"], "names": "pseudonyms"}).encode(),
        BoundContext.export_parameters(fake.project, export, "host"),
        object_id=parameters_id,
    )
    grant = seal_key(
        fake.keys.x25519,
        key,
        purpose="export-key-grant",
        subject_id=parameters_id,
        epoch=1,
        root=fake.root,
        export_id=export,
    )
    state = fake.exports[export]
    statement = {
        "admins": state["statement"],
        "none": None,
        "forged": fake.export_statement(
            export,
            "host",
            7,
            parameters_id,
            1,
            forged,
            seed=os.urandom(32),
            signer=fake.admin_id,
        ),
    }[with_statement]
    state.update(
        status="queued",
        destination="host",
        statement=statement,
        parameters={"id": parameters_id, "epoch": 1, "key": b64(grant), "ciphertext": b64(forged)},
    )
    fake.export_queue.append(export)
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "failed"
    message = fake.note(export, fake.exports[export]["error"])["message"]
    expected = "carries no signed statement" if with_statement == "none" else "does not verify"
    assert expected in message
    assert "parts" not in fake.calls and export not in fake.parts


def test_an_export_needs_an_admins_statement(tmp_path: Path) -> None:
    """A lease that differs from the admin's statement in any field (here the days the archive
    is kept) is refused (YGG1 1.3 §6.3)."""
    fake = FakeExportApi()
    export = fake.add_export(fake.series_with("P-1", [b"scan"]), days=7)
    fake.exports[export]["days"] = 30
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "failed"
    assert "does not verify" in fake.note(export, fake.exports[export]["error"])["message"]


@pytest.mark.parametrize("legacy", ["parameters", "grants"])
def test_pre_1_2_exports_are_refused(tmp_path: Path, legacy: str) -> None:
    """A 1.1 `export-parameters` object (bound to the project only), or keys granted with a
    job's purpose (`bound-object-key-grant`): an export worker opens neither (YGG1 1.2)."""
    fake = FakeExportApi()
    if legacy == "parameters":
        export = fake.add_export(fake.series_with("P-1", [b"scan"]), legacy_parameters=True)
        expected = "parameters do not verify"
    else:
        objects = fake.series_with("P-1", [b"scan"])
        export = fake.add_export(objects, purpose="bound-object-key-grant")
        expected = "does not open for export"
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "failed"
    assert expected in fake.note(export, fake.exports[export]["error"])["message"]
    assert "parts" not in fake.calls


def test_damaged_ciphertext_fails_with_signed_details(tmp_path: Path) -> None:
    fake = FakeExportApi()
    objects = fake.series_with("P-1", [os.urandom(100_000)])
    asset = objects[-1]
    damaged = bytearray(fake.objects[asset["url"]])
    damaged[37 + 65536 + 16 + 5] ^= 1
    fake.objects[asset["url"]] = bytes(damaged)
    asset["sha256"] = hashlib.sha256(damaged).hexdigest()
    export = fake.add_export(objects)
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "failed"
    message = fake.note(export, fake.exports[export]["error"])["message"]
    assert f"asset {asset['id']} does not decrypt" in message
    assert export not in fake.parts


def test_unknown_formats_and_bad_parameters_fail(tmp_path: Path) -> None:
    fake = FakeExportApi()
    first = fake.add_export(fake.series_with("P-1", [b"x"]), {"formats": ["made-up-format"]})
    second = fake.add_export(fake.series_with("P-2", [b"y"]), {"formats": []})
    exporter = worker(fake, tmp_path)
    asyncio.run(exporter.run(max_exports=2))
    assert (
        "does not write made-up-format" in fake.note(first, fake.exports[first]["error"])["message"]
    )
    assert (
        "invalid export parameters" in fake.note(second, fake.exports[second]["error"])["message"]
    )


def test_worker_destination_and_purge(tmp_path: Path) -> None:
    fake = FakeExportApi()
    export = fake.add_export(fake.series_with("P-1", [b"scan"]), destination="worker")
    output = tmp_path / "out"
    output.mkdir()
    loose = os.umask(0o022)  # review finding R1-I1: whatever the umask, plaintext stays private
    try:
        exporter = run_one(fake, tmp_path, output_dir=output)
    finally:
        os.umask(loose)
    state = fake.exports[export]
    assert state["status"] == "ready"
    assert stat.S_IMODE((output / export).stat().st_mode) == 0o700
    assert stat.S_IMODE((output / export / "part-0001.zip").stat().st_mode) == 0o600
    data = (output / export / "part-0001.zip").read_bytes()
    assert state["completed"] == [
        {"number": 1, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    ]
    assert "manifest.json" in files_of(data)
    note = fake.note(export, state["location"])
    assert note["message"].endswith(str((output / export).resolve()))
    state["status"] = "expired"
    assert asyncio.run(exporter.purge()) == [export]
    assert not (output / export).exists()
    assert fake.exports[export]["status"] == "purged"


def worker_export(fake: FakeExportApi, damaged: bool = False) -> str:
    """A `worker`-destination export over three parts (two assets a part); with ``damaged``, the
    last asset does not decrypt, after the other parts were written."""
    fake.part_limits["partMaxEntries"] = 2
    objects = fake.series_with("P-1", [os.urandom(1000) for _ in range(5)])
    if damaged:
        asset = objects[-1]
        container = bytearray(fake.objects[asset["url"]])
        container[-5] ^= 1
        fake.objects[asset["url"]] = bytes(container)
        asset["sha256"] = hashlib.sha256(container).hexdigest()
    return fake.add_export(objects, destination="worker")


def test_a_failed_worker_export_leaves_no_plaintext(tmp_path: Path) -> None:
    """Review finding G2-L4: parts written before the failure (plaintext on the institution's
    disk) are deleted with the part being written, and the failure is reported."""
    fake = FakeExportApi()
    export = worker_export(fake, damaged=True)
    output = tmp_path / "out"
    seen: list[list[str]] = []
    fake.hooks["fail"] = lambda body: seen.append(
        sorted(p.name for p in (output / export).iterdir())
    )
    run_one(fake, tmp_path, output_dir=output)
    assert fake.exports[export]["status"] == "failed"
    assert seen and "part-0002.zip" in seen[0]  # there was plaintext on disk
    assert not (output / export).exists()


def test_a_cancelled_worker_export_leaves_no_plaintext(tmp_path: Path) -> None:
    """Review finding G2-L4: cancelled after its first part was written."""
    fake = FakeExportApi()
    export = worker_export(fake)
    output = tmp_path / "out"
    written: list[list[str]] = []

    def cancel(body: dict[str, Any]) -> httpx2.Response | None:
        if "progress" in body and "status" not in body and not written:
            written.append(sorted(p.name for p in (output / export).iterdir()))
            fake.exports[export]["status"] = "cancelled"
        return None

    fake.hooks["heartbeat"] = cancel
    run_one(fake, tmp_path, output_dir=output)
    assert fake.exports[export]["status"] == "cancelled"
    assert written == [["part-0002.zip"]]
    assert not (output / export).exists()
    assert "fail" not in fake.calls


def test_failed_and_cancelled_worker_exports_are_purged(tmp_path: Path) -> None:
    """What a worker that crashed mid-export left is deleted when the server lists it."""
    fake = FakeExportApi()
    output = tmp_path / "out"
    exporter = worker(fake, tmp_path, output_dir=output)
    ended = {}
    for status in ("failed", "cancelled"):
        export = worker_export(fake)
        fake.export_queue.remove(export)
        (output / export).mkdir(parents=True)
        (output / export / "part-0001.zip.partial").write_bytes(b"plaintext")
        fake.exports[export]["status"] = status
        ended[export] = status
    assert sorted(asyncio.run(exporter.purge())) == sorted(ended)
    assert list(output.iterdir()) == []
    assert all(fake.exports[e]["status"] == "purged" for e in ended)


def test_worker_destination_needs_an_output_dir(tmp_path: Path) -> None:
    fake = FakeExportApi()
    export = fake.add_export(fake.series_with("P-1", [b"scan"]), destination="worker")
    run_one(fake, tmp_path)
    message = fake.note(export, fake.exports[export]["error"])["message"]
    assert "--output-dir" in message


def test_transient_storage_errors_are_retried(tmp_path: Path) -> None:
    fake = FakeExportApi()
    export = fake.add_export(fake.series_with("P-1", [os.urandom(10_000)]))
    fake.failing_downloads = 2
    run_one(fake, tmp_path)
    assert fake.exports[export]["status"] == "ready"


def test_large_assets_stream_in_windows(tmp_path: Path) -> None:
    """A 12 MiB asset read in 1 MiB Range windows into 5 MiB chunks: three uploads."""
    fake = FakeExportApi()
    content = os.urandom(12 << 20)
    export = fake.add_export(fake.series_with("P-1", [content]))
    started = time.monotonic()
    run_one(fake, tmp_path, window_bytes=1 << 20)
    assert fake.exports[export]["status"] == "ready"
    assert fake.calls.count("parts") >= 3
    files = files_of(fake.parts[export][1])
    assert content in files.values()
    assert time.monotonic() - started < 60


def test_descriptor_command(capsys: pytest.CaptureFixture[str]) -> None:
    assert cli_main(["descriptor"]) == 0
    printed = capsys.readouterr().out.encode()
    assert printed == EXPORT_DESCRIPTOR
    descriptor = json.loads(printed)
    validator = schema("urn:ygg:schema:export:worker-descriptor:1")
    assert list(validator.iter_errors(descriptor)) == []
    assert set(descriptor["formats"]) == set(native.SUPPORTED_FORMATS) | set(STANDARD_FORMATS)


def test_cli_needs_its_settings(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli_main(["run", "--url", "https://x.test"]) == 2
    assert "YGG_EXPORT_WORKER_ID" in capsys.readouterr().err
    code = cli_main(
        ["run", "--url", "https://x.test", "--processor", "p", "--tofu", "--chunk-mib", "1"]
    )
    assert code == 2
