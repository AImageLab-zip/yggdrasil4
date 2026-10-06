"""The processor API, part II (WP-29b): logs, output uploads and results.

As in `test_processors.py`, every request a test sends to the processor API and every response it
gets back is validated against `specs/processor/api/`. The processor side encrypts with the SDK's
`yggdrasil_processor.crypto`, and members read what it wrote back through the project API.
"""

import asyncio
import base64
import hashlib
import json
import os
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx2
import pytest
from fastapi import FastAPI
from signing import b64
from sqlalchemy import update
from test_annotations import TASKS, Lab, lab, manifest_text  # noqa: F401
from test_data import data  # noqa: F401
from test_manifests import publication
from test_processors import VERSION, Bench, Proc, bench, processors_manifest, valid  # noqa: F401
from test_projects import problem_type

from ygg_api.auth.sessions import get_app_settings
from ygg_api.projects.models import Project
from ygg_api.settings import Settings
from ygg_api.storage import Storage
from yggdrasil_processor.crypto import (
    decrypt_asset,
    encrypt_asset,
    open_key,
    open_small_object,
    random_object_key,
    seal_key,
    seal_small_object,
)

MIB = 1024 * 1024
MASK = f"mask@{VERSION}"
LABELMAP = "ygg.segmentation.labelmap@1"
PARAMETERS_HASH = hashlib.sha256(b'{"threshold":300}').hexdigest()


@dataclass
class Run:
    """A job a processor claimed: it seals what it writes to the epoch key of its context."""

    proc: Proc
    lease: dict[str, Any]
    public_key: bytes
    epoch: int
    keys: dict[str, bytes] = field(default_factory=dict)
    """The random key of every object it sealed, by object ID."""

    @property
    def job(self) -> str:
        return str(self.lease["job"])

    def path(self, suffix: str) -> str:
        return f"/jobs/{self.job}{suffix}"

    def sealed(
        self, object_id: str, plaintext: bytes, object_type: str, revision: int = 0
    ) -> dict[str, Any]:
        key = random_object_key()
        self.keys[object_id] = key
        return {
            "epoch": self.epoch,
            "sealedKey": b64(
                seal_key(self.public_key, key, purpose="object-key", subject_id=object_id, epoch=1)
            ),
            "ciphertext": b64(
                seal_small_object(
                    key, plaintext, object_type=object_type, object_id=object_id, revision=revision
                )
            ),
        }

    async def log(self, *lines: tuple[int, str], lease: str | None = None) -> httpx2.Response:
        entries = []
        for seq, message in lines:
            line_id = str(uuid.uuid7())
            content = json.dumps({"level": "info", "message": message, "progress": 0.5})
            valid("job-log-entry", json.loads(content))
            entries.append(
                {
                    "id": line_id,
                    "seq": seq,
                    "time": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
                    "content": self.sealed(line_id, content.encode(), "job-log"),
                }
            )
        body = {"lease": lease or self.lease["lease"], "entries": entries}
        return await self.proc.post(self.path("/logs"), body, payload="job-log-request")

    def container(self, asset_id: str, plaintext: bytes) -> tuple[bytes, dict[str, Any]]:
        """The encrypted asset and its upload request entry (without the target)."""
        key = random_object_key()
        self.keys[asset_id] = key
        container = b"".join(
            encrypt_asset(
                key,
                asset_id,
                epoch=1,
                key_mode="sealed",
                plaintext_length=len(plaintext),
                source=[plaintext],
            )
        )
        entry = {
            "id": asset_id,
            "size": len(container),
            "sha256": hashlib.sha256(container).hexdigest(),
            "chunkSize": 65536,
            "epoch": self.epoch,
            "sealedKey": b64(
                seal_key(self.public_key, key, purpose="object-key", subject_id=asset_id, epoch=1)
            ),
        }
        return container, entry

    async def slots(self, *entries: dict[str, Any]) -> httpx2.Response:
        body = {"lease": self.lease["lease"], "assets": list(entries)}
        response = await self.proc.post(self.path("/uploads"), body, payload="upload-request")
        if response.status_code == 200:
            valid("upload-response", response.json())
        return response

    async def complete(self, *asset_ids: str) -> httpx2.Response:
        body = {"lease": self.lease["lease"], "assets": list(asset_ids)}
        return await self.proc.post(
            self.path("/uploads:complete"), body, payload="upload-complete-request"
        )

    async def upload(self, target: dict[str, str], plaintext: bytes = b"mask voxels" * 100) -> str:
        """Request a slot, PUT the container and complete it; returns the asset ID."""
        asset_id = str(uuid.uuid7())
        container, entry = self.container(asset_id, plaintext)
        slots = await self.slots({**entry, "target": target})
        assert slots.status_code == 200, slots.text
        await put(slots.json()["slots"][0], container)
        done = await self.complete(asset_id)
        assert done.status_code == 204, done.text
        return asset_id

    def result(
        self,
        target: dict[str, str],
        assets: list[str] | None = None,
        *,
        task: str = MASK,
        type_: str = LABELMAP,
        annotation_id: str | None = None,
    ) -> dict[str, Any]:
        annotation_id = annotation_id or str(uuid.uuid7())
        payload = {"body": {"labels": ["tumour"], "mask": {"asset": assets[0] if assets else None}}}
        result: dict[str, Any] = {
            "id": annotation_id,
            "task": task,
            "type": type_,
            "target": target,
            "parametersHash": PARAMETERS_HASH,
            "payload": self.sealed(
                annotation_id, json.dumps(payload).encode(), "annotation-payload", revision=1
            ),
        }
        if assets:
            result["assets"] = assets
        return result

    async def results(self, *annotations: dict[str, Any]) -> httpx2.Response:
        body = {"lease": self.lease["lease"], "annotations": list(annotations)}
        response = await self.proc.post(self.path("/results"), body, payload="results-request")
        if response.status_code == 200:
            valid("results-response", response.json())
        return response

    async def finish(self) -> dict[str, Any]:
        response = await self.proc.post(
            self.path(":complete"), {"lease": self.lease["lease"]}, payload="complete-request"
        )
        assert response.status_code == 200, response.text
        valid("job", response.json())
        result: dict[str, Any] = response.json()
        return result


async def put(slot: dict[str, Any], content: bytes) -> None:
    async with httpx2.AsyncClient() as http:
        if slot["mode"] == "put":
            response = await http.put(slot["url"], content=content, headers=slot.get("headers"))
            assert response.status_code == 200, response.text
            return
        size = slot["partSize"]
        for part in slot["parts"]:
            start = (part["number"] - 1) * size
            response = await http.put(part["url"], content=content[start : start + size])
            assert response.status_code == 200, response.text


async def claimed(bench: Bench, proc: Proc, series: str, inputs: list[str]) -> Run:  # noqa: F811
    """A job on ``series`` (reading ``inputs``), claimed and running."""
    await bench.queued(proc, [series], inputs)
    lease = await proc.claim()
    assert lease is not None
    context = (await proc.get("/context")).json()
    run = Run(proc, lease, base64.b64decode(context["epoch"]["publicKey"]), lease["epoch"])
    assert (await proc.beat(lease, "running")).status_code == 200
    return run


def series_target(series: str) -> dict[str, str]:
    return {"kind": "series", "id": series}


@pytest.fixture
def small_parts(app: FastAPI, settings: Settings) -> Iterator[Settings]:
    """Multipart from 6 MiB, in 5 MiB parts (the S3 minimum)."""
    changed = settings.model_copy(
        update={"upload_multipart_threshold_bytes": 6 * MIB, "upload_part_size_bytes": 5 * MIB}
    )
    app.dependency_overrides[get_app_settings] = lambda: changed
    yield changed
    app.dependency_overrides.pop(get_app_settings)


# --- End to end -------------------------------------------------------------------------------


async def test_job_end_to_end(bench: Bench) -> None:  # noqa: F811
    """Claim → logs → upload → results → complete; members read everything back."""
    proc = await bench.register()
    series, assets = await bench.series_with_assets()
    run = await claimed(bench, proc, series, [series, *assets])

    # Logs: idempotent by seq.
    assert (await run.log((0, "loading"), (1, "thresholding"))).status_code == 204
    assert (await run.log((1, "a retry"), (0, "another"))).status_code == 204
    assert (await run.log((2, "writing"))).status_code == 204
    page = await bench.admin.get(f"{bench.url}/jobs/{run.job}/logs", params={"limit": 2})
    assert page.status_code == 200, page.text
    first = page.json()
    assert [line["seq"] for line in first["items"]] == [0, 1] and first["next"] == 1
    rest = (
        await bench.admin.get(f"{bench.url}/jobs/{run.job}/logs", params={"after": first["next"]})
    ).json()
    assert [line["seq"] for line in rest["items"]] == [2] and rest["next"] is None
    epoch_key = bytes(bench.ring.epochs[1])
    messages = []
    for line in [*first["items"], *rest["items"]]:
        content = line["content"]
        key = open_key(
            epoch_key,
            base64.b64decode(content["sealedKey"]),
            purpose="object-key",
            subject_id=line["id"],
            epoch=1,
        )
        entry = json.loads(
            open_small_object(
                key,
                base64.b64decode(content["ciphertext"]),
                object_type="job-log",
                object_id=line["id"],
            )
        )
        valid("job-log-entry", entry)
        messages.append(entry["message"])
    assert messages == ["loading", "thresholding", "writing"]

    # Upload: the first request moves the job to `uploading`.
    plaintext = os.urandom(70_000)
    asset_id = str(uuid.uuid7())
    container, entry = run.container(asset_id, plaintext)
    slots = await run.slots({**entry, "target": series_target(series)})
    assert slots.status_code == 200, slots.text
    slot = slots.json()["slots"][0]
    assert (slot["asset"], slot["mode"]) == (asset_id, "put")
    assert (await proc.beat(run.lease)).json()["status"] == "uploading"
    early = await run.complete(asset_id)
    assert (early.status_code, problem_type(early)) == (409, "upload-incomplete")
    again = await run.slots({**entry, "target": series_target(series)})
    assert again.status_code == 200, again.text
    await put(again.json()["slots"][0], container)
    assert (await run.complete(asset_id)).status_code == 204
    assert (await run.complete(asset_id)).status_code == 204
    repeated = await run.slots({**entry, "target": series_target(series)})
    assert (repeated.status_code, problem_type(repeated)) == (422, "already-uploaded")

    # Results: a proposal with the provenance the server sets.
    result = run.result(series_target(series), [asset_id])
    posted = await run.results(result)
    assert posted.status_code == 200, posted.text
    (stored,) = posted.json()["annotations"]
    assert stored["id"] == result["id"]
    assert (stored["status"], stored["revision"], stored["task"]) == ("proposal", 1, MASK)
    assert stored["provenance"] == {
        "actor": {"kind": "processor", "id": "threshold", "version": "1.0.0"},
        "job": run.job,
        "method": "automatic",
        "parametersHash": PARAMETERS_HASH,
    }
    again_posted = await run.results(result)
    assert (again_posted.status_code, again_posted.json()) == (200, posted.json())

    done = await run.finish()
    assert done["status"] == "succeeded"
    assert done["outputs"] == [asset_id, result["id"]]
    listed = (await bench.admin.get(f"{bench.url}/jobs")).json()["items"]
    assert listed[0]["outputs"] == [asset_id, result["id"]]

    # Members see the proposal and open its payload and mask with the epoch key.
    annotation = (await bench.admin.get(f"{bench.url}/annotations/{result['id']}")).json()
    assert (annotation["status"], annotation["assets"]) == ("proposal", [asset_id])
    sealed = annotation["payload"]
    assert (sealed["keyMode"], sealed["epoch"]) == ("sealed", 1)
    payload_key = open_key(
        epoch_key,
        base64.b64decode(sealed["sealedKey"]),
        purpose="object-key",
        subject_id=result["id"],
        epoch=1,
    )
    body = open_small_object(
        payload_key,
        base64.b64decode(sealed["enc"]),
        object_type="annotation-payload",
        object_id=result["id"],
        revision=1,
    )
    assert json.loads(body)["body"]["mask"]["asset"] == asset_id
    row = (await bench.admin.get(f"{bench.url}/assets/{asset_id}")).json()
    assert (row["role"], row["state"], row["seriesId"]) == ("derived", "complete", series)
    assert (row["encMeta"]["enc"], row["encMeta"]["keyMode"]) == ("", "sealed")
    asset_key = open_key(
        epoch_key,
        base64.b64decode(row["encMeta"]["sealedKey"]),
        purpose="object-key",
        subject_id=asset_id,
        epoch=1,
    )
    url = (
        await bench.admin.post(f"{bench.url}/assets/downloads", json={"ids": [asset_id]})
    ).json()["downloads"][0]["url"]
    async with httpx2.AsyncClient() as http:
        downloaded = (await http.get(url)).content
    assert decrypt_asset(asset_key, asset_id, downloaded) == plaintext

    actions = await bench.actions()
    tail = [a for a in actions if a.startswith(("job.", "annotation."))]
    assert tail[-4:] == ["job.grant", "job.claim", "annotation.create", "job.complete"]
    assert actions.count("asset.upload") == len(assets) + 1


async def test_failure_details_reach_members(bench: Bench) -> None:  # noqa: F811
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    run = await claimed(bench, proc, series, [series, *assets])
    error_id = str(uuid.uuid7())
    content = json.dumps({"level": "error", "message": "out of memory"}).encode()
    error = {"id": error_id, "content": run.sealed(error_id, content, "job-log")}
    body = {"lease": run.lease["lease"], "error": error}
    failed = await proc.post(run.path(":fail"), body, payload="fail-request")
    assert failed.status_code == 200, failed.text
    detail = (await bench.admin.get(f"{bench.url}/jobs/{run.job}")).json()
    assert detail["status"] == "failed"
    assert detail["error"] == body["error"]
    assert (await bench.admin.get(f"{bench.url}/jobs/{run.job}/logs")).json() == {
        "items": [],
        "next": None,
    }


async def test_multipart_output(bench: Bench, small_parts: Settings) -> None:  # noqa: F811
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    run = await claimed(bench, proc, series, [series, *assets])
    asset_id = str(uuid.uuid7())
    container, entry = run.container(asset_id, os.urandom(7 * MIB))
    slots = await run.slots({**entry, "target": series_target(series)})
    assert slots.status_code == 200, slots.text
    slot = slots.json()["slots"][0]
    assert (slot["mode"], slot["partSize"], len(slot["parts"])) == ("multipart", 5 * MIB, 2)
    await put(slot, container)
    assert (await run.complete(asset_id)).status_code == 204
    posted = await run.results(run.result(series_target(series), [asset_id]))
    assert posted.status_code == 200, posted.text


async def test_output_urls_store_only_the_declared_bytes(
    bench: Bench,  # noqa: F811
    storage: Storage,
    small_parts: Settings,
) -> None:
    """Processor slots are bound like members' (WP-39, review finding M6): a PUT URL signs the
    container's length and SHA-256, a part URL its length, and completion checks the digest."""
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    run = await claimed(bench, proc, series, [series, *assets])
    small_id, big_id = str(uuid.uuid7()), str(uuid.uuid7())
    small, small_entry = run.container(small_id, b"mask voxels" * 100)
    big, big_entry = run.container(big_id, os.urandom(7 * MIB))
    target = series_target(series)
    slots = await run.slots({**small_entry, "target": target}, {**big_entry, "target": target})
    assert slots.status_code == 200, slots.text
    single, multi = slots.json()["slots"]
    checksum = base64.b64encode(hashlib.sha256(small).digest()).decode()
    assert single["headers"] == {
        "Content-Type": "application/octet-stream",
        "x-amz-checksum-sha256": checksum,
    }

    async def refused(url: str, content: bytes, headers: dict[str, str] | None = None) -> bool:
        async with httpx2.AsyncClient() as http:
            try:
                response = await http.put(url, content=content, headers=headers)
            except httpx2.TransportError:
                return True  # Storage closed the connection on the oversized body.
        return response.status_code in {400, 403}

    assert await refused(single["url"], small + os.urandom(MIB), single["headers"])
    assert await refused(single["url"], os.urandom(len(small)), single["headers"])
    assert await refused(multi["parts"][0]["url"], big[: 6 * MIB])

    # Bytes that got past the URLs (here through the internal client) fail completion.
    key = f"p/{bench.ring.setup.id}/a/{small_id}"
    await asyncio.to_thread(
        storage.client.put_object, Bucket=storage.bucket, Key=key, Body=os.urandom(len(small))
    )
    mismatch = await run.complete(small_id)
    assert (mismatch.status_code, problem_type(mismatch)) == (409, "checksum-mismatch")
    assert await storage.head(key) is None

    await put(single, small)
    await put(multi, big)
    assert (await run.complete(small_id, big_id)).status_code == 204


# --- Checks -----------------------------------------------------------------------------------


async def test_uploads_are_checked(bench: Bench) -> None:  # noqa: F811
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    other = (await bench.lab.tree()).series[0]
    tree = await bench.lab.tree()
    run = await claimed(bench, proc, series, [series, *assets])

    def entry(**changes: Any) -> dict[str, Any]:
        _, made = run.container(str(uuid.uuid7()), b"x" * 10)
        return {**made, "target": series_target(series), **changes}

    async def refused(item: dict[str, Any]) -> tuple[int, str]:
        response = await run.slots(item)
        return response.status_code, problem_type(response)

    assert await refused(entry(target=series_target(other))) == (422, "invalid-output")
    assert await refused(entry(target={"kind": "patient", "id": tree.patient})) == (
        422,
        "invalid-output",
    )
    assert await refused(entry(target=series_target(str(uuid.uuid7())))) == (
        422,
        "invalid-output",
    )
    assert await refused(entry(epoch=2)) == (409, "epoch-mismatch")
    assert await refused(entry(chunkSize=1024)) == (422, "invalid-chunk-size")
    assert await refused(entry(size=40)) == (422, "invalid-size")
    duplicate = entry()
    response = await run.slots(duplicate, duplicate)
    assert (response.status_code, problem_type(response)) == (422, "duplicate-id")

    # An asset of the job's series counts as inside it; the asset is filed under its series.
    inside = entry(target={"kind": "asset", "id": assets[0]})
    assert (await run.slots(inside)).status_code == 200
    # Reusing the ID differently is a conflict.
    assert await refused({**inside, "target": series_target(series)}) == (409, "id-taken")

    # The quota counts pending outputs.
    async with bench.sessionmaker() as db:
        await db.execute(
            update(Project).where(Project.id == bench.ring.setup.id).values(quota_storage_bytes=1)
        )
        await db.commit()
    assert await refused(entry()) == (409, "quota-exceeded")

    unknown = await run.complete(str(uuid.uuid7()))
    assert (unknown.status_code, problem_type(unknown)) == (422, "unknown-asset")
    # A member's asset is not the job's.
    mine = await run.complete(assets[0])
    assert (mine.status_code, problem_type(mine)) == (422, "unknown-asset")


async def test_results_are_checked(bench: Bench) -> None:  # noqa: F811
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    other_series, other_assets = await bench.series_with_assets(1)
    run = await claimed(bench, proc, series, [series, *assets])
    target = series_target(series)

    async def refused(item: dict[str, Any]) -> tuple[int, str]:
        response = await run.results(item)
        return response.status_code, problem_type(response)

    # Another job's asset (the processor's own, for another target).
    await bench.queued(proc, [other_series], [other_series, *other_assets])
    other_lease = await proc.claim()
    assert other_lease is not None
    other_run = Run(proc, other_lease, run.public_key, 1)
    foreign = await other_run.upload(series_target(other_series))
    assert await refused(run.result(target, [foreign])) == (422, "invalid-output")
    # An asset this job requested for another target.
    elsewhere = await run.upload({"kind": "asset", "id": assets[0]})
    assert await refused(run.result(target, [elsewhere])) == (422, "invalid-output")
    # An asset not completed.
    pending_id = str(uuid.uuid7())
    _, pending = run.container(pending_id, b"y" * 10)
    assert (await run.slots({**pending, "target": target})).status_code == 200
    assert await refused(run.result(target, [pending_id])) == (409, "upload-incomplete")
    # Tasks outside the lease's outputs, a type other than the task's, targets outside the job.
    assert await refused(
        run.result(target, task=f"finding@{VERSION}", type_="ygg.classification.single@1")
    ) == (422, "invalid-output")
    assert await refused(run.result(target, type_="ygg.geometry.box@1")) == (
        422,
        "invalid-output",
    )
    assert await refused(run.result(series_target(other_series))) == (422, "invalid-output")
    assert await refused(run.result({"kind": "asset", "id": assets[0]})) == (
        422,
        "invalid-output",
    )
    # A task ref of a manifest version that lacks the task.
    assert await refused(run.result(target, task="mask@1")) == (422, "invalid-output")

    # The good one, then a different body under its ID.
    asset_id = await run.upload(target)
    good = run.result(target, [asset_id])
    assert (await run.results(good)).status_code == 200
    changed = {**good, "parametersHash": hashlib.sha256(b"").hexdigest()}
    assert await refused(changed) == (409, "id-taken")
    assert await refused(run.result(target, annotation_id=asset_id)) == (409, "id-taken")

    # A stale epoch: the project rotated since the processor read its context.
    await bench.ring.rotate()
    late = run.result(target)
    assert await refused(late) == (409, "epoch-mismatch")
    logged = await run.log((0, "late"))
    assert (logged.status_code, problem_type(logged)) == (409, "epoch-mismatch")
    _, stale = run.container(str(uuid.uuid7()), b"z")
    slots = await run.slots({**stale, "target": target})
    assert (slots.status_code, problem_type(slots)) == (409, "epoch-mismatch")

    # A lost lease fences every output route.
    await bench.expire(run.job)
    lost = await run.results(run.result(target))
    assert (lost.status_code, problem_type(lost)) == (409, "lease-lost")
    lost_log = await run.log((5, "lost"))
    assert (lost_log.status_code, problem_type(lost_log)) == (409, "lease-lost")


async def test_reruns_supersede_unreviewed_results(bench: Bench) -> None:  # noqa: F811
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    target = series_target(series)

    async def run_once() -> tuple[Run, str]:
        run = await claimed(bench, proc, series, [series, *assets])
        asset_id = await run.upload(target)
        result = run.result(target, [asset_id])
        posted = await run.results(result)
        assert posted.status_code == 200, posted.text
        return run, str(result["id"])

    first_run, _ = await run_once()
    await first_run.finish()
    # Re-running replaces the unreviewed proposal.
    second_run, second = await run_once()
    await second_run.finish()
    live = (await bench.admin.get(f"{bench.url}/annotations", params={"targetId": series})).json()
    assert [item["id"] for item in live["items"]] == [second]
    assert "annotation.delete" in await bench.actions()

    # A reviewer's rejection lets the next run replace it too; an acceptance blocks it.
    reviewed = await bench.lab.status(bench.admin, {"id": second, "revision": 1}, "rejected")
    assert reviewed.status_code == 200, reviewed.text
    third_run, third = await run_once()
    await third_run.finish()
    accepted = await bench.lab.status(bench.admin, {"id": third, "revision": 1}, "accepted")
    assert accepted.status_code == 200, accepted.text
    fourth = await claimed(bench, proc, series, [series, *assets])
    asset_id = await fourth.upload(target)
    blocked = await fourth.results(fourth.result(target, [asset_id]))
    assert (blocked.status_code, problem_type(blocked)) == (409, "annotation-exists")

    # A run under a new lease of the same job supersedes the results of the lost one.
    await fourth.proc.post(fourth.path(":fail"), {"lease": fourth.lease["lease"]})
    rejected = await bench.lab.status(bench.admin, {"id": third, "revision": 1}, "rejected")
    assert rejected.status_code == 200, rejected.text
    run = await claimed(bench, proc, series, [series, *assets])
    lost_asset = await run.upload(target)
    lost = run.result(target, [lost_asset])
    assert (await run.results(lost)).status_code == 200
    await bench.expire(run.job)
    await bench.run_expiry()
    retry_lease = await proc.claim()
    assert retry_lease is not None and retry_lease["job"] == run.job
    retry = Run(proc, retry_lease, run.public_key, 1)
    retry_asset = await retry.upload(target)
    again = retry.result(target, [retry_asset])
    assert (await retry.results(again)).status_code == 200
    live = (await bench.admin.get(f"{bench.url}/annotations", params={"targetId": series})).json()
    assert [item["id"] for item in live["items"]] == [again["id"]]


async def test_auto_accept(bench: Bench) -> None:  # noqa: F811
    tasks = [{**task, "autoAccept": True} if task["id"] == "mask" else task for task in TASKS]
    document = json.loads(processors_manifest(VERSION + 1))
    document["tasks"] = json.loads(manifest_text(VERSION + 1, tasks))["tasks"]
    text = json.dumps(document)
    published = await bench.admin.post(
        f"{bench.url}/manifests", json=publication(bench.ring.setup, text)
    )
    assert published.status_code == 201, published.text
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    run = await claimed(bench, proc, series, [series, *assets])
    assert run.lease["outputs"] == [{"output": "mask", "task": f"mask@{VERSION + 1}"}]
    asset_id = await run.upload(series_target(series))
    posted = await run.results(
        run.result(series_target(series), [asset_id], task=f"mask@{VERSION + 1}")
    )
    assert posted.status_code == 200, posted.text
    assert posted.json()["annotations"][0]["status"] == "accepted"
