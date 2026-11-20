"""The runner against the in-memory fake API (`fake_api.py`), on every supported Python.

The real server runs the same flows in `apps/api/tests/test_processor_sdk.py`; here the fake lets
tests answer each call as they need (cancellations, lost leases, epoch changes, transient errors).
"""

from __future__ import annotations

import asyncio
import base64
import gzip
import hashlib
import json
import random
import threading
from pathlib import Path
from typing import Any

import fake_api
import httpx2
import pytest
from fake_api import DESCRIPTOR_BYTES, STORAGE, FakeApi, problem

from yggdrasil_processor import Job, Runner, metadata_only
from yggdrasil_processor.crypto import (
    HEADER_BYTES,
    AnnotationSignature,
    BoundContext,
    Output,
    Ygg1Error,
    encrypt_asset,
    parameters_hash,
    random_object_key,
    seal_bound_object,
    seal_key,
    sign_annotation,
    sign_output,
    uuid7,
    verify_output,
)
from yggdrasil_processor.labelmap import Geometry, nifti_header, read_labelmap, write_labelmap
from yggdrasil_processor.trust import TrustError, sync_log


@pytest.fixture(autouse=True)
def _no_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    """Retries without waiting."""
    monkeypatch.setattr(random, "uniform", lambda a, b: 0.0)


def runner(fake: FakeApi, function: Any, tmp_path: Path, **kwargs: Any) -> Runner:
    """A runner anchored on ``fake``'s root, unless the test passes ``root`` or ``tofu``."""
    http = httpx2.AsyncClient(transport=fake.transport(), base_url="https://api.test")
    if "root" not in kwargs and not kwargs.get("tofu"):
        kwargs["root"] = fake.root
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


def stand_in(data: bytes) -> bytes:
    """A labelmap holding ``data`` in rows of 1024 voxels (the last padded with 0), stored rather
    than deflated so its size follows the data's."""
    rows = -(-len(data) // 1024)
    voxels = data.ljust(rows * 1024, b"\0")
    return gzip.compress(nifti_header(Geometry.pixel(1024, rows)) + voxels, 0, mtime=0)


def copy(job: Job) -> None:
    """Writes the input back multiplied as the voxels of a labelmap, and a text note."""
    (series,) = job.targets_as("series")
    (asset,) = series.assets
    assert series.meta == {"kind": "series", "sequence": "T1"}
    assert asset.meta == {"kind": "asset", "format": "nifti", "mediaType": "application/gzip"}
    assert asset.path.name.endswith(".nii.gz")
    data = asset.read_bytes() * int(job.parameters["gain"])
    job.log("copied", progress=0.5)
    job.add_labelmap("mask", series, stand_in(data), {1: "foreground"})
    job.add_annotation("note", series, {"text": f"{len(data)} bytes"})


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
    # An HMAC under the parameters' key, never the plain SHA-256 (review finding L20).
    hashed = parameters_hash(fake.parameters_keys[job], b'{"gain":3}')
    assert mask["parametersHash"] == hashed != hashlib.sha256(b'{"gain":3}').hexdigest()
    payload = fake.opened(mask["id"], mask["payload"], "annotation-payload", revision=1)
    (asset_id,) = mask["assets"]
    assert payload == {
        "body": {
            "mask": {"asset": asset_id, "encoding": "nifti+gzip"},
            # Counted from the mask written (contracts 1.44.0): value 1 is in content 300 times.
            "segments": [{"value": 1, "label": "foreground", "voxels": 900}],
        },
        "selector": {"space": "voxel", "frameOfReference": "series"},
    }
    assert fake.asset_plaintext(asset_id) == stand_in(content * 3)
    assert fake.uploaded[asset_id]["target"] == mask["target"]
    assert fake.uploaded[asset_id]["chunkSize"] == 65536
    assert fake.opened(note["id"], note["payload"], "annotation-payload", revision=1) == {
        "body": {"text": f"{len(content) * 3} bytes"}
    }
    assert "assets" not in note
    assert fake.messages() == ["copied", "uploading 1 assets and 2 results"]
    assert fake.calls[:4] == ["context", "log", "claim", "heartbeat"]
    assert json.loads((tmp_path / "trust.json").read_text())["project"] == fake.project
    # The working directory is gone with the job.
    assert [p.name for p in tmp_path.iterdir()] == ["trust.json"]


def test_masks_of_video_frames_name_their_frame(tmp_path: Path) -> None:
    """A propagation writes one mask per video frame: each result names its frame, as its
    payload's pixel selector does."""
    fake = FakeApi()
    job_id = fake.add_job(b"video")
    width, height = 4, 3
    grid = Geometry.pixel(width, height)

    def propagate(job: Job) -> None:
        (series,) = job.targets_as("series")
        (video,) = series.assets
        for frame in (0, 7):
            column = frame % width
            voxels = bytes(1 if x == column else 0 for _ in range(height) for x in range(width))
            mask = write_labelmap(grid, voxels)
            job.add_frame_mask("mask", video, frame, mask, {1: "foreground"})
        with pytest.raises(ValueError, match="pixel selector"):
            job.add_annotation(
                "mask",
                video,
                {"mask": {"asset": str(uuid7()), "encoding": "nifti+gzip"}, "segments": []},
                selector={"space": "pixel", "frame": 2},
                frame=3,
            )

    run(runner(fake, propagate, tmp_path).run(max_jobs=1))
    assert fake.status[job_id] == "succeeded"
    assert [result["frame"] for result in fake.results] == [0, 7]
    for result, frame in zip(fake.results, (0, 7), strict=True):
        payload = fake.opened(result["id"], result["payload"], "annotation-payload", revision=1)
        assert payload["selector"] == {"space": "pixel", "frame": frame}
        assert payload["body"]["segments"] == [{"value": 1, "label": "foreground", "voxels": 3}]
        assert result["target"]["kind"] == "asset"
        (asset_id,) = result["assets"]
        assert read_labelmap(fake.asset_plaintext(asset_id), grid).geometry.dimensions == (4, 3, 1)


def test_every_output_is_signed(tmp_path: Path) -> None:
    """Review finding M2: a sealed key proves nothing about its writer, so every output
    (asset, result payload, log line, failure details) carries the processor's signature
    (specs/ygg1 §6.2), which verifies under the key its `processor` record registered."""
    fake = FakeApi()
    fake.add_job(b"abc")
    failing = fake.add_job(b"abc", parameters=None)  # gain 2: the second job fails below.

    def function(job: Job) -> None:
        if job.parameters["gain"] == 2:
            raise ValueError("refused")
        copy(job)

    run(runner(fake, function, tmp_path).run(max_jobs=2))
    state, _ = sync_log(fake.project, fake.log, None, root=fake.root)

    def check(
        type_: str, object_id: str, sealed: dict[str, Any], content: bytes, revision: int
    ) -> None:
        # Version 2 (YGG1 1.3): bound to the hash of the statement of the job that wrote it.
        output = Output(
            processor_id=fake.processor_id,
            type=type_,
            object_id=object_id,
            epoch=int(sealed["epoch"]),
            sealed_key=base64.b64decode(sealed["sealedKey"]),
            content=content,
            revision=revision,
            statement_hash=fake.statements[fake.jobs_of[object_id]],
        )
        verify_output(state, output, base64.b64decode(sealed["signature"]))
        # Read as version 1, or under another job's statement, it does not verify.
        for other in (None, hashlib.sha256(b"another statement").digest()):
            with pytest.raises(Ygg1Error):
                verify_output(
                    state,
                    Output(**{**output.__dict__, "statement_hash": other}),
                    base64.b64decode(sealed["signature"]),
                )
        # Another key, or the same signature over other content, does not verify.
        with pytest.raises(Ygg1Error):
            verify_output(
                state,
                Output(**{**output.__dict__, "content": content + b"x"}),
                base64.b64decode(sealed["signature"]),
            )

    (asset_id,) = fake.uploaded
    container = fake.objects[f"{STORAGE}/upload/{asset_id}"]
    check("asset", asset_id, fake.uploaded[asset_id], container[:HEADER_BYTES], 0)
    assert len(fake.results) == 2
    for result in fake.results:
        payload = result["payload"]
        check(
            "annotation-payload", result["id"], payload, base64.b64decode(payload["ciphertext"]), 1
        )
    assert fake.lines
    for line in fake.lines:
        content = line["content"]
        check("job-log", line["id"], content, base64.b64decode(content["ciphertext"]), 0)
    error = fake.errors[failing]
    check(
        "job-log",
        error["id"],
        error["content"],
        base64.b64decode(error["content"]["ciphertext"]),
        0,
    )
    assert fake.opened(error["id"], error["content"], "job-log")["message"] == "ValueError: refused"


def test_uploads_send_the_bound_headers(tmp_path: Path) -> None:
    """A single PUT's URL signs the type and the container's SHA-256: the runner sends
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
    assert fake.asset_plaintext(asset_id) == stand_in(b"x" * 2000)
    payload = fake.opened(
        fake.results[0]["id"], fake.results[0]["payload"], "annotation-payload", revision=1
    )
    # A value the mask does not hold counts 0.
    assert payload["body"]["segments"] == [{"value": 1, "label": "foreground", "voxels": 0}]


def test_async_functions_are_awaited(tmp_path: Path) -> None:
    fake = FakeApi()
    job = fake.add_job(b"abc")

    async def function(job: Job) -> None:
        await asyncio.sleep(0)
        copy(job)

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    assert fake.status[job] == "succeeded"


def test_a_metadata_only_function_downloads_no_asset(tmp_path: Path) -> None:
    fake = FakeApi()
    job = fake.add_job(b"abc")
    seen: list[tuple[bool, bool]] = []

    @metadata_only
    def function(job: Job) -> None:
        for asset in job.assets.values():
            seen.append((asset.downloaded, asset.path.exists()))
        job.log("metadata")

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    assert fake.status[job] == "succeeded"
    assert seen and all(entry == (False, False) for entry in seen)
    assert fake.ranges == []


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


def test_a_task_without_the_outputs_labels_fails_before_the_function(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The manifest's mask task lost the label the descriptor's output writes.
    mask = {**fake_api.TASKS[0], "config": {"labels": [{"id": "other", "name": "Other"}]}}
    monkeypatch.setattr(fake_api, "TASKS", [mask, *fake_api.TASKS[1:]])
    fake = FakeApi()
    job = fake.add_job(b"abc")
    ran: list[str] = []

    run(runner(fake, lambda job: ran.append(job.id), tmp_path).run(max_jobs=1))
    assert ran == [] and fake.status[job] == "failed"
    error = fake.errors[job]
    message = fake.opened(error["id"], error["content"], "job-log")["message"]
    assert "output 'mask' writes labels that its task 'mask' lacks: foreground" in message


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
    assert f"the metadata of {moved} {obj['id']} could not be opened" in message


@pytest.mark.parametrize("swap", ["another-job", "version-1"])
def test_parameters_of_another_job_are_refused(tmp_path: Path, swap: str) -> None:
    """Review finding G2-L3: the server attaches an earlier job's parameters (same processor
    and epoch, its grant included) to another job, or serves a version 1 `job-parameters`
    object. Parameters are bound to their job since YGG1 1.2, so the job fails unread."""
    fake = FakeApi()
    if swap == "another-job":
        job = fake.add_job(b"abc", parameters_of=uuid7())
    else:
        job = fake.add_job(b"abc", legacy_parameters=True)
    ran: list[Job] = []
    run(runner(fake, ran.append, tmp_path).run(max_jobs=1))
    assert ran == []
    assert fake.status[job] == "failed"
    error = fake.errors[job]
    message = fake.opened(error["id"], error["content"], "job-log")["message"]
    assert f"the parameters are not bound to job {job}" in message
    assert fake.results == []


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


def renamed(fake: FakeApi, version: int) -> dict[str, Any]:
    """Manifest ``version`` with its tasks' names changed, as an operator could serve it."""
    document: dict[str, Any] = json.loads(fake.manifest_text(version))
    for task in document["tasks"]:
        task["name"] = "Swapped " + task["name"]
    return document


def serving(fake: FakeApi, manifest: Any) -> None:
    """Has the fake's context serve ``manifest`` (a function of the context's) instead."""

    def answer(body: dict[str, Any]) -> httpx2.Response:
        context = fake.context()
        context["manifest"] = manifest(context["manifest"])
        return httpx2.Response(200, json=context)

    fake.hooks["context"] = answer


def test_the_manifest_is_checked_against_the_log(tmp_path: Path) -> None:
    """Review finding G2-M6: the operator serves other task configs or names than the admin
    published. The runner checks the SHA-256 of the served text against the log's `manifest`
    record, and refuses a mismatch before claiming anything."""
    # The text as published and a swapped parsed document: the text's document is used.
    fake = FakeApi()
    serving(fake, lambda served: {**served, "document": renamed(fake, 3)})
    context = run(runner(fake, copy, tmp_path).refresh())
    assert context.manifest == json.loads(fake.manifest_text(3))
    assert context.manifest_version == 3

    cases: list[tuple[str, Any, str]] = [
        (
            "text",
            lambda f: lambda served: {**served, "text": json.dumps(renamed(f, 3))},
            "not the one the signed log publishes",
        ),
        (
            "missing",
            lambda f: lambda served: {k: v for k, v in served.items() if k != "text"},
            "exact text",
        ),
        (
            "older",
            lambda f: lambda served: f.served_manifest(2),
            "not the current version 3",
        ),
        (
            "unlogged",
            lambda f: lambda served: {**served, "version": 4},
            "not the current version 3",
        ),
    ]
    for name, manifest, message in cases:
        fake = FakeApi()
        fake.add_job(b"abc")
        serving(fake, manifest(fake))
        with pytest.raises(TrustError, match=message):
            run(runner(fake, copy, tmp_path, state=f"{name}.json").run(max_jobs=1))
        assert "claim" not in fake.calls, name


def test_a_manifest_published_between_the_reads(tmp_path: Path) -> None:
    """The context is read before the log: a version published in between is in the log but not
    in that context, which is read again."""
    fake = FakeApi()
    reads = 0

    def answer(body: dict[str, Any]) -> httpx2.Response:
        nonlocal reads
        reads += 1
        context = fake.context()
        if reads == 1:
            context["manifest"] = fake.served_manifest(2)
        return httpx2.Response(200, json=context)

    fake.hooks["context"] = answer
    context = run(runner(fake, copy, tmp_path).refresh())
    assert context.manifest_version == 3 and reads == 2


def forged(real: FakeApi) -> FakeApi:
    """Review finding H2: the operator's own log for the real project and registration, served at
    the processor's first contact. Its genesis, admin and epoch key are the operator's; the
    `processor` record repeats what the server knows (ID, keys, entry, descriptor hash, access).
    The jobs are the real ones, with the grants real members made."""
    operator = FakeApi(
        keys=real.keys, project=real.project, processor_id=real.processor_id, access=real.access
    )
    operator.objects = real.objects
    operator.queue, operator.status = real.queue, real.status
    return operator


def test_a_forged_log_at_first_contact(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    """The review's PoC (H2). Before the fix, the runner pinned the forged root on first contact,
    opened the real member's grants and sealed the outputs to the operator's epoch key."""
    real = FakeApi()
    job = real.add_job(b"abc")
    operator = forged(real)
    assert operator.root != real.root

    # Anchored on the real root (the registration dialog's value): refused before any claim.
    with pytest.raises(TrustError, match="not the configured root"):
        run(runner(operator, copy, tmp_path, root=real.root).run(max_jobs=1))
    assert "claim" not in operator.calls
    assert not (tmp_path / "trust.json").exists()

    # Neither an anchor nor --tofu: the runner refuses to start.
    operator.calls.clear()
    with pytest.raises(TrustError, match="no trust anchor"):
        run(runner(operator, copy, tmp_path, root=None).run(max_jobs=1))
    assert "context" not in operator.calls

    # --tofu: it runs and warns, but the real member's grants are bound to the real root, so
    # nothing of the real project opens under the forged log.
    with caplog.at_level("WARNING", logger="yggdrasil_processor"):
        run(runner(operator, copy, tmp_path, state="tofu.json", tofu=True).run(max_jobs=1))
    assert "trust on first use" in caplog.text
    assert operator.status[job] == "failed"
    assert operator.results == [] and operator.uploaded == {}
    error = operator.errors[job]
    message = operator.opened(error["id"], error["content"], "job-log")["message"]
    # Refused at its statement (YGG1 1.3), which the real member signed under the real root.
    assert "a statement of another project history" in message


def test_a_full_project_wrap_opens_only_under_its_root(tmp_path: Path) -> None:
    """A full-project wrap is bound to the root too (`bound-epoch-key`): an operator who forges
    the log cannot hand the processor the real project's key under it, nor its own key under
    the real log."""
    real = FakeApi(access="full-project")
    operator = forged(real)
    operator.wrap = real.wrap  # type: ignore[method-assign]
    with pytest.raises(TrustError, match=r"project key .* does not open"):
        run(runner(operator, copy, tmp_path, tofu=True).refresh())


def test_the_pinned_root_must_be_the_configured_one(tmp_path: Path) -> None:
    fake = FakeApi()
    run(runner(fake, copy, tmp_path, tofu=True).refresh())
    # The same state file, now anchored on another root: a hard error, never a re-pin.
    other = bytes(32)
    with pytest.raises(TrustError, match="pins root"):
        run(runner(fake, copy, tmp_path, root=other).refresh())
    assert bytes.fromhex(json.loads((tmp_path / "trust.json").read_text())["root"]) == fake.root
    # Anchored on the right root, the pin from --tofu stands.
    run(runner(fake, copy, tmp_path).refresh())


def test_the_state_directory(tmp_path: Path) -> None:
    """Without an anchor the pin is everything: no writable state directory, no start. With the
    root, a lost pin is harmless and the runner works without one."""
    fake = FakeApi()
    job = fake.add_job(b"abc")
    with pytest.raises(TrustError, match="not writable"):
        run(runner(fake, copy, tmp_path, state="missing/trust.json", tofu=True).refresh())
    run(runner(fake, copy, tmp_path, state="missing/trust.json").run(max_jobs=1))
    assert fake.status[job] == "succeeded"
    assert not (tmp_path / "missing").exists()


def test_member_rows_with_a_sealed_key_are_refused(tmp_path: Path) -> None:
    """Members write patients, studies and series with derived keys (specs/ygg1 §2.3): a lease
    that hands a full-project processor a `sealed` key for one is refused."""
    fake = FakeApi(access="full-project")
    job = fake.add_job(b"abc")
    series = next(o for o in fake.queue[-1]["objects"] if o["kind"] == "series")
    _, series["key"] = fake.object_key(series["id"], "sealed")
    ran: list[Job] = []
    run(runner(fake, ran.append, tmp_path).run(max_jobs=1))
    assert ran == []
    assert fake.status[job] == "failed"
    error = fake.errors[job]
    assert "key mode" in fake.opened(error["id"], error["content"], "job-log")["message"]


# --- Job statements (YGG1 1.3 §6.3; review finding R1-M3) ---------------------------------------


def _forge_asset(fake: FakeApi, lease: dict[str, Any], content: bytes, mode: str) -> None:
    """The server replaces the job's asset with one of its own making, under a key of its own:
    granted to the processor (``grant``, per-job) or sealed to the epoch key (``sealed``), its
    metadata a member's, as it can with public keys only."""
    obj = next(o for o in lease["objects"] if o["kind"] == "asset")
    key = random_object_key()
    container = b"".join(
        encrypt_asset(
            key,
            obj["id"],
            epoch=1,
            key_mode="derived" if mode == "grant" else "sealed",
            plaintext_length=len(content),
            source=[content],
        )
    )
    fake.objects[obj["url"]] = container
    meta = {"kind": "asset", "format": "nifti", "mediaType": "application/gzip"}
    obj.update(
        size=len(container),
        sha256=hashlib.sha256(container).hexdigest(),
        meta=base64.b64encode(
            seal_bound_object(
                key,
                json.dumps(meta).encode(),
                BoundContext.entity_meta(fake.project, "asset", obj["parent"]),
                object_id=obj["id"],
            )
        ).decode(),
    )
    if mode == "grant":
        obj["key"] = fake.grant(obj["id"], key)
    else:
        sealed = seal_key(
            bytes(fake.epochs[1].public_key),
            key,
            purpose="object-key",
            subject_id=obj["id"],
            epoch=1,
        )
        obj["key"] = {"epoch": 1, "mode": "sealed", "sealedKey": base64.b64encode(sealed).decode()}


def _forge_granted(fake: FakeApi, lease: dict[str, Any], kind: str) -> None:
    """The server lists an input of ``kind`` (an asset, the series entity, or an added
    annotation) under a key of its own, granted to the processor (``bound-object-key-grant``,
    HPKE base mode to its public key, bound to the public root), as it can with public keys
    only. The member's statement stays untouched."""
    if kind == "asset":
        _forge_asset(fake, lease, b"FORGED-PIXELS", "grant")
        return
    series = next(o for o in lease["objects"] if o["kind"] == "series")
    key = random_object_key()
    if kind == "series":
        series.update(
            meta=base64.b64encode(
                seal_bound_object(
                    key,
                    json.dumps({"kind": "series", "sequence": "FORGED"}).encode(),
                    BoundContext.entity_meta(fake.project, "series", series["parent"]),
                    object_id=series["id"],
                    revision=1,
                )
            ).decode(),
            key=fake.grant(series["id"], key),
        )
        return
    annotation = uuid7()
    envelope = {
        "id": annotation,
        "revision": 1,
        "type": "note",
        "task": "note@3",
        "target": {"kind": "series", "id": series["id"]},
        "provenance": {"actor": {"kind": "member", "id": fake.admin_id}},
    }
    payload = seal_bound_object(
        key,
        json.dumps({"body": {"text": "FORGED"}}).encode(),
        BoundContext.annotation_payload(fake.project, "series", series["id"], "note@3"),
        object_id=annotation,
        revision=1,
    )
    lease["objects"].append(
        {
            "kind": "annotation",
            "envelope": envelope,
            "payload": base64.b64encode(payload).decode(),
            "key": fake.grant(annotation, key),
        }
    )


@pytest.mark.parametrize("access", ["per-job", "full-project"])
@pytest.mark.parametrize(
    "forgery",
    [
        "no-statement",
        "outsider",
        "inputs",
        "parameters",
        "targets",
        "another-job",
        "granted-asset",
        "granted-series",
        "granted-annotation",
    ],
)
def test_a_job_no_member_asked_for_is_refused(tmp_path: Path, access: str, forgery: str) -> None:
    """Review finding R1-M3: with public keys only, the server can grant a processor keys of its
    own and seal parameters of its own for the real job ID (HPKE base mode authenticates no
    sender), and list a member-style asset `sealed` to the public epoch key. Before YGG1 1.3 the
    runner ran such a job on server-chosen pixels and parameters and signed the results. The
    member's job statement covers the job, the targets, the parameters and the grants: a job
    without one, signed by a key the log does not make a member's, or whose inputs, parameters
    or targets differ from it, fails before anything is opened. A full-project processor's
    statement covers no grants: a granted input of any kind is refused (review finding R2-M1)."""
    fake = FakeApi(access=access)
    job = fake.add_job(b"real", signed=forgery != "no-statement")
    lease = fake.queue[-1]
    expected = "does not verify"
    if forgery == "no-statement":
        expected = "carries no signed statement"
    elif forgery == "outsider":
        lease["statement"] = fake.job_statement(lease, seed=random_object_key())
    elif forgery == "inputs":
        _forge_asset(fake, lease, b"FORGED-PIXELS", "grant" if access == "per-job" else "sealed")
        if access == "full-project":
            # No grants to cover: a member's asset is `derived`, never `sealed` (YGG1 §2.3).
            expected = "a member's asset uses key mode derived"
    elif forgery == "parameters":
        parameters_id, key = uuid7(), random_object_key()
        lease["parameters"] = {
            "id": parameters_id,
            "epoch": 1,
            "key": fake.grant(parameters_id, key)["grant"],
            "ciphertext": base64.b64encode(
                seal_bound_object(
                    key,
                    b'{"gain":7}',
                    BoundContext.job_parameters(fake.project, job),
                    object_id=parameters_id,
                )
            ).decode(),
        }
    elif forgery == "targets":
        lease["targets"].append({"kind": "series", "id": uuid7()})
    elif forgery.startswith("granted-"):
        # Review finding R2-M1: under full-project access the member's statement covers no
        # grants (u8(0)), so a granted input of any kind is refused before it is opened; under
        # per-job access the forged grant does not match the statement's digest.
        _forge_granted(fake, lease, forgery.removeprefix("granted-"))
        if access == "full-project":
            expected = "has full-project access: its job statement covers no grants"
    else:
        # The statement of another job the member asked for.
        fake.add_job(b"other")
        lease["statement"] = fake.queue.pop()["statement"]
    ran: list[Job] = []
    run(runner(fake, ran.append, tmp_path).run(max_jobs=1))
    assert ran == [] and fake.status[job] == "failed"
    error = fake.errors[job]
    assert expected in fake.opened(error["id"], error["content"], "job-log")["message"]
    assert fake.results == [] and fake.uploaded == {}


def test_a_processors_sealed_input_needs_its_signature(tmp_path: Path) -> None:
    """A full-project processor reads another processor's output (a derived asset, `sealed`)
    only once its output signature verifies against a processor of the log (YGG1 §2.3, §6.2):
    without it, or signed by another key, the job fails; with it, the job runs."""
    for case in ("unsigned", "forged", "signed"):
        fake = FakeApi(access="full-project")
        job = fake.add_job(b"real")
        lease = fake.queue[-1]
        _forge_asset(fake, lease, b"PROCESSOR OUTPUT", "sealed")
        obj = next(o for o in lease["objects"] if o["kind"] == "asset")
        del obj["meta"]  # a processor's output carries no metadata
        output = Output(
            processor_id=fake.processor_id,
            type="asset",
            object_id=obj["id"],
            epoch=1,
            sealed_key=base64.b64decode(obj["key"]["sealedKey"]),
            content=fake.objects[obj["url"]][:HEADER_BYTES],
            statement_hash=hashlib.sha256(b"its job's statement").digest(),
        )
        seed = fake.keys.ed25519_seed if case == "signed" else random_object_key()
        if case != "unsigned":
            obj["writtenBy"] = {
                "processor": fake.processor_id,
                "signature": base64.b64encode(sign_output(seed, fake.root, output)).decode(),
                "statementHash": base64.b64encode(output.statement_hash or b"").decode(),
            }
        lease["statement"] = fake.job_statement(lease)
        read: list[bytes] = []

        def function(j: Job, read: list[bytes] = read) -> None:
            (series,) = j.targets_as("series")
            read.append(series.assets[0].read_bytes())

        (tmp_path / case).mkdir()
        run(runner(fake, function, tmp_path / case).run(max_jobs=1))
        if case == "signed":
            assert read == [b"PROCESSOR OUTPUT"] and fake.status[job] == "succeeded"
        else:
            assert read == [] and fake.status[job] == "failed"
            error = fake.errors[job]
            message = fake.opened(error["id"], error["content"], "job-log")["message"]
            assert ("without its signature" if case == "unsigned" else "signed it") in message


# --- Signed inputs under per-job access (threat-model limit 20) -------------------------


@pytest.mark.parametrize("case", ["unsigned", "no-sealed-key", "forged", "signed"])
def test_a_granted_processor_output_needs_its_signature(tmp_path: Path, case: str) -> None:
    """A per-job processor reads another processor's output (a derived asset) through a key the
    member granted, which replaces the sealed key the writer signed. Since contracts 1.27.0 the
    lease repeats that sealed key in ``writtenBy``: the runner verifies the output signature over
    it and the header, then opens the content with the grant. Without the signature or the
    sealed key, or signed by another key, the job fails."""
    fake = FakeApi(access="per-job")
    job = fake.add_job(b"real")
    lease = fake.queue[-1]
    obj = next(o for o in lease["objects"] if o["kind"] == "asset")
    key = random_object_key()
    container = b"".join(
        encrypt_asset(
            key,
            obj["id"],
            epoch=1,
            key_mode="sealed",
            plaintext_length=len(b"PROCESSOR OUTPUT"),
            source=[b"PROCESSOR OUTPUT"],
        )
    )
    fake.objects[obj["url"]] = container
    sealed = seal_key(
        bytes(fake.epochs[1].public_key), key, purpose="object-key", subject_id=obj["id"], epoch=1
    )
    del obj["meta"], obj["metaRevision"]  # a processor's output carries no metadata
    obj.update(
        size=len(container),
        sha256=hashlib.sha256(container).hexdigest(),
        key=fake.grant(obj["id"], key),
    )
    output = Output(
        processor_id=fake.processor_id,
        type="asset",
        object_id=obj["id"],
        epoch=1,
        sealed_key=sealed,
        content=container[:HEADER_BYTES],
    )
    seed = random_object_key() if case == "forged" else fake.keys.ed25519_seed
    if case != "unsigned":
        obj["writtenBy"] = {
            "processor": fake.processor_id,
            "signature": base64.b64encode(sign_output(seed, fake.root, output)).decode(),
        }
        if case != "no-sealed-key":
            obj["writtenBy"]["sealedKey"] = base64.b64encode(sealed).decode()
    lease["statement"] = fake.job_statement(lease)
    read: list[bytes] = []

    def function(j: Job) -> None:
        (series,) = j.targets_as("series")
        read.append(series.assets[0].read_bytes())

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    if case == "signed":
        assert read == [b"PROCESSOR OUTPUT"] and fake.status[job] == "succeeded"
        return
    assert read == [] and fake.status[job] == "failed"
    error = fake.errors[job]
    message = fake.opened(error["id"], error["content"], "job-log")["message"]
    expected = {
        "unsigned": "without its signature",
        "no-sealed-key": "without the key it signed",
        "forged": "signed it",
    }[case]
    assert expected in message


@pytest.mark.parametrize("access", ["per-job", "full-project"])
@pytest.mark.parametrize("case", ["unsigned", "another-author", "forged", "signed"])
def test_a_members_annotation_input_needs_its_authors_signature(
    tmp_path: Path, access: str, case: str
) -> None:
    """A member's annotation among a job's inputs must carry
    its writer's annotation signature (YGG1 1.7 §6.5), verified against the replayed log, so a
    server cannot pass one of its own, or another member's, off as this author's."""
    fake = FakeApi(access=access)
    job = fake.add_job(b"real")
    lease = fake.queue[-1]
    series = next(o for o in lease["objects"] if o["kind"] == "series")
    annotation = uuid7()
    author = fake.admin_id if case != "another-author" else uuid7()
    envelope = {
        "id": annotation,
        "revision": 1,
        "type": "note",
        "task": "note@3",
        "target": {"kind": "series", "id": series["id"]},
        "provenance": {"actor": {"kind": "user", "id": author}, "method": "manual"},
        "status": "submitted",
        "created": "2026-10-08T10:00:00.000Z",
        "modified": "2026-10-08T10:00:00.000Z",
    }
    key, access_ = fake.object_key(annotation, "derived")
    context = BoundContext.annotation_payload(fake.project, "series", series["id"], "note@3")
    payload = seal_bound_object(
        key,
        json.dumps({"body": {"text": "a reader's note"}}).encode(),
        context,
        object_id=annotation,
        revision=1,
    )
    obj: dict[str, Any] = {
        "kind": "annotation",
        "envelope": envelope,
        "payload": base64.b64encode(payload).decode(),
        "key": access_,
    }
    if case != "unsigned":
        seed = random_object_key() if case == "forged" else bytes(fake.admin)
        signature = sign_annotation(
            seed,
            AnnotationSignature(
                fake.root, fake.admin_id, author, annotation, 1, 1, context, None, (), payload
            ),
        )
        obj["signedBy"] = {
            "user": fake.admin_id,
            "signature": base64.b64encode(signature).decode(),
        }
    lease["objects"].append(obj)
    lease["statement"] = fake.job_statement(lease)
    notes: list[str] = []

    def function(j: Job) -> None:
        notes.extend(a.payload["body"]["text"] for a in j.annotations)

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    if case == "signed":
        assert notes == ["a reader's note"] and fake.status[job] == "succeeded"
        return
    assert notes == [] and fake.status[job] == "failed"
    error = fake.errors[job]
    message = fake.opened(error["id"], error["content"], "job-log")["message"]
    expected = {
        "unsigned": "carries no member's signature",
        "another-author": "not by its writer",
        "forged": "does not verify",
    }[case]
    assert expected in message
