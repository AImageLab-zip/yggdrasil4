"""The runner against the in-memory fake API (`fake_api.py`), on every supported Python.

The real server runs the same flows in `apps/api/tests/test_processor_sdk.py`; here the fake lets
tests answer each call as they need (cancellations, lost leases, epoch changes, transient errors).
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import random
import threading
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fake_api import DESCRIPTOR_BYTES, STORAGE, FakeApi, problem

from yggdrasil_processor import Job, Runner
from yggdrasil_processor.crypto import uuid7
from yggdrasil_processor.trust import TrustError


@pytest.fixture(autouse=True)
def _no_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    """Retries without waiting."""
    monkeypatch.setattr(random, "uniform", lambda a, b: 0.0)


def runner(fake: FakeApi, function: Any, tmp_path: Path, **kwargs: Any) -> Runner:
    http = httpx2.AsyncClient(transport=fake.transport(), base_url="https://api.test")
    return Runner(
        function,
        processor_id=fake.processor_id,
        token=fake.token,
        keys=fake.keys,
        descriptor=kwargs.pop("descriptor", DESCRIPTOR_BYTES),
        state_path=tmp_path / kwargs.pop("state", "trust.json"),
        api=http,
        work_dir=tmp_path,
        wait=0,
        **kwargs,
    )


def run(coroutine: Any) -> Any:
    return asyncio.run(coroutine)


def copy(job: Job) -> None:
    """Writes the input back doubled as a labelmap stand-in, and a text note."""
    (series,) = job.targets_as("series")
    (asset,) = series.assets
    assert series.meta == {"kind": "series", "sequence": "T1"}
    assert asset.meta == {"kind": "asset", "format": "nifti", "mediaType": "application/gzip"}
    assert asset.path.name.endswith(".nii.gz")
    data = asset.read_bytes() * int(job.parameters["gain"])
    job.log("copied", progress=0.5)
    job.add_labelmap("mask", series, data, {1: "foreground"})
    job.add_annotation("note", series, {"value": f"{len(data)} bytes"})


@pytest.mark.parametrize("access", ["per-job", "full-project"])
def test_a_job_runs_end_to_end(tmp_path: Path, access: str) -> None:
    fake = FakeApi(access=access)
    content = bytes(range(256)) * 300
    job = fake.add_job(content)
    run(runner(fake, copy, tmp_path).run(max_jobs=1))

    assert fake.status[job] == "succeeded"
    mask, note = fake.results
    assert (mask["task"], mask["type"], mask["method"]) == (
        "mask@3",
        "ygg.segmentation.labelmap@1",
        "automatic",
    )
    assert mask["parametersHash"] == hashlib.sha256(b'{"gain":3}').hexdigest()
    payload = fake.opened(mask["id"], mask["payload"], "annotation-payload", revision=1)
    (asset_id,) = mask["assets"]
    assert payload == {
        "body": {
            "mask": {"asset": asset_id, "encoding": "nifti+gzip"},
            "segments": [{"value": 1, "label": "foreground"}],
        },
        "selector": {"space": "voxel", "frameOfReference": "series"},
    }
    assert fake.asset_plaintext(asset_id) == content * 3
    assert fake.uploaded[asset_id]["target"] == mask["target"]
    assert fake.uploaded[asset_id]["chunkSize"] == 65536
    assert fake.opened(note["id"], note["payload"], "annotation-payload", revision=1) == {
        "body": {"value": f"{len(content) * 3} bytes"}
    }
    assert "assets" not in note
    assert fake.messages() == ["copied", "uploading 1 assets and 2 results"]
    assert fake.calls[:4] == ["context", "log", "claim", "heartbeat"]
    assert json.loads((tmp_path / "trust.json").read_text())["project"] == fake.project
    # The working directory is gone with the job.
    assert [p.name for p in tmp_path.iterdir()] == ["trust.json"]


def test_uploads_send_the_bound_headers(tmp_path: Path) -> None:
    """A single PUT's URL signs the type and the container's SHA-256 (WP-39): the runner sends
    the headers its slot lists, and storage refuses the PUT without them."""
    fake = FakeApi()
    fake.add_job(b"voxels" * 100)
    run(runner(fake, copy, tmp_path).run(max_jobs=1))
    (asset_id,) = fake.uploaded
    url = f"{STORAGE}/upload/{asset_id}"
    sent = fake.put_headers[url]
    container = fake.objects[url]
    assert sent["content-type"] == "application/octet-stream"
    assert (
        sent["x-amz-checksum-sha256"]
        == base64.b64encode(hashlib.sha256(container).digest()).decode()
    )
    assert hashlib.sha256(container).hexdigest() == fake.uploaded[asset_id]["sha256"]


def test_parameter_defaults_and_multipart_uploads(tmp_path: Path) -> None:
    fake = FakeApi(multipart=True)
    job = fake.add_job(b"x" * 1000, parameters=None)
    seen: dict[str, Any] = {}

    def function(job: Job) -> None:
        seen.update(job.parameters)
        seen["hash"] = job.parameters_hash
        copy(job)

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    assert fake.status[job] == "succeeded"
    assert seen == {"gain": 2, "hash": hashlib.sha256(b"").hexdigest()}
    (asset_id,) = fake.results[0]["assets"]
    assert fake.asset_plaintext(asset_id) == b"x" * 2000


def test_async_functions_are_awaited(tmp_path: Path) -> None:
    fake = FakeApi()
    job = fake.add_job(b"abc")

    async def function(job: Job) -> None:
        await asyncio.sleep(0)
        copy(job)

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    assert fake.status[job] == "succeeded"


def test_a_failing_function_fails_the_job(tmp_path: Path) -> None:
    fake = FakeApi()
    job = fake.add_job(b"abc")

    def function(job: Job) -> None:
        job.log("trying")
        raise ValueError("no foreground")

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    assert fake.status[job] == "failed"
    error = fake.errors[job]
    assert fake.opened(error["id"], error["content"], "job-log") == {
        "level": "error",
        "message": "ValueError: no foreground",
    }
    assert fake.messages() == ["trying"]
    assert fake.results == []


@pytest.mark.parametrize("moved", ["series", "asset"])
def test_inputs_bound_to_another_parent_are_refused(tmp_path: Path, moved: str) -> None:
    """Review finding M2: the server moves a row to another parent in the lease (or the
    database). Its metadata is bound to the parent its writer saw, so the job reads nothing."""
    fake = FakeApi()
    job = fake.add_job(b"abc")
    lease = fake.queue[-1]
    obj = next(o for o in lease["objects"] if o["kind"] == moved)
    obj["parent"] = uuid7()
    ran: list[Job] = []
    run(runner(fake, ran.append, tmp_path).run(max_jobs=1))
    assert ran == []
    assert fake.status[job] == "failed"
    error = fake.errors[job]
    message = fake.opened(error["id"], error["content"], "job-log")["message"]
    assert f"the metadata of {moved} {obj['id']} does not verify" in message


def test_cancellation_stops_the_job(tmp_path: Path) -> None:
    fake = FakeApi()
    job = fake.add_job(b"abc")
    observed = threading.Event()

    def function(job: Job) -> None:
        fake.status[job.id] = "cancelled"
        for _ in range(100):
            if job.cancelled:
                observed.set()
                job.check()
            threading.Event().wait(0.05)
        copy(job)

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    assert observed.is_set()
    assert fake.status[job] == "cancelled"
    assert fake.results == [] and fake.uploaded == {}
    assert "fail" not in fake.calls and "complete" not in fake.calls


def test_a_lost_lease_drops_the_job(tmp_path: Path) -> None:
    fake = FakeApi()
    job = fake.add_job(b"abc")
    fake.hooks["results"] = lambda body: problem(409, "lease-lost")
    run(runner(fake, copy, tmp_path).run(max_jobs=1))
    assert fake.status[job] == "uploading"
    assert "fail" not in fake.calls and "complete" not in fake.calls


def test_an_epoch_change_reseals_to_the_new_epoch(tmp_path: Path) -> None:
    fake = FakeApi()
    job = fake.add_job(b"abc")

    def function(job: Job) -> None:
        fake.rotate()
        copy(job)

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    assert fake.status[job] == "succeeded"
    assert {a["payload"]["epoch"] for a in fake.results} == {2}
    assert {a["epoch"] for a in fake.uploaded.values()} == {2}
    # The context and the log were read again after the refusal.
    assert fake.calls.count("context") == 2


def test_transient_failures_are_retried(tmp_path: Path) -> None:
    fake = FakeApi()
    job = fake.add_job(b"abc")
    failures = {"claim": 2, "results": 1}

    def flaky(name: str) -> Any:
        def hook(body: dict[str, Any]) -> httpx2.Response | None:
            if failures[name]:
                failures[name] -= 1
                return problem(503, "unavailable")
            return None

        return hook

    fake.hooks["claim"] = flaky("claim")
    fake.hooks["results"] = flaky("results")
    fake.failing_downloads = 2
    run(runner(fake, copy, tmp_path).run(max_jobs=1))
    assert fake.status[job] == "succeeded"
    assert fake.calls.count("claim") == 3
    assert len(fake.results) == 2
    assert fake.failing_downloads == 0


def test_stop_ends_an_idle_runner(tmp_path: Path) -> None:
    fake = FakeApi()

    async def main() -> None:
        processor = runner(fake, copy, tmp_path)
        running = asyncio.ensure_future(processor.run())
        claimed = asyncio.Event()
        fake.hooks["claim"] = lambda body: claimed.set() if fake.calls.count("claim") >= 3 else None
        await claimed.wait()
        processor.stop()
        await asyncio.wait_for(running, 5)

    run(main())


def test_unverifiable_contexts_are_refused(tmp_path: Path) -> None:
    fake = FakeApi()
    other = json.dumps({**json.loads(DESCRIPTOR_BYTES), "version": "9.9.9"}).encode()
    with pytest.raises(TrustError, match="another descriptor"):
        run(runner(fake, copy, tmp_path, descriptor=other).refresh())

    # A record with a bad signature anywhere in the log.
    tampered = FakeApi()
    signed = tampered.log[1]["signed"]
    signed["signature"] = signed["signature"][:-4] + "AAA="
    with pytest.raises(TrustError, match="does not verify"):
        run(runner(tampered, copy, tmp_path, state="tampered.json").refresh())

    # A removed processor.
    removed = FakeApi()
    removed.sign("removal", subjectId=removed.processor_id)
    with pytest.raises(TrustError, match="removed"):
        run(runner(removed, copy, tmp_path, state="removed.json").refresh())

    # A context whose epoch key is not the logged one.
    swapped = FakeApi()
    swapped.rotate()
    swapped.epoch_record = swapped.log[1]["signed"]
    with pytest.raises(TrustError, match="epoch record"):
        run(runner(swapped, copy, tmp_path, state="swapped.json").refresh())
