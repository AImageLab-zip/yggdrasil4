"""Robustness against the fake API: invalid payloads fail the job before anything is posted, dropped
downloads resume with Range requests, and one process runs several jobs at once."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fake_api import FakeApi
from test_runner import _no_backoff, copy, run, runner, stand_in  # noqa: F401 (the fixture)

from yggdrasil_processor import Job, PayloadError
from yggdrasil_processor.trust import TrustError

CONTENT = bytes(range(256)) * 1200
"""300 KiB: five YGG1 chunks."""


def test_add_annotation_refuses_an_invalid_body(tmp_path: Path) -> None:
    fake = FakeApi()
    job = fake.add_job(b"abc")
    raised: list[str] = []

    def function(job: Job) -> None:
        (series,) = job.targets_as("series")
        with pytest.raises(PayloadError, match="'text' is a required property") as error:
            job.add_annotation("note", series, {"value": "3 bytes"})
        raised.append(str(error.value))
        copy(job)

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    assert raised == [
        "output 'note' is not a valid ygg.value.text@1 body: body: 'text' is a required property"
    ]
    assert fake.status[job] == "succeeded"


def test_an_invalid_payload_fails_the_job_before_anything_is_posted(tmp_path: Path) -> None:
    """A payload changed after it was added is checked again: the job fails with the problem,
    and no upload slot is requested and no result posted."""
    fake = FakeApi()
    job = fake.add_job(b"abc")

    def function(job: Job) -> None:
        copy(job)
        job.output_annotations[0].payload["body"]["segments"][0]["value"] = 0

    run(runner(fake, function, tmp_path).run(max_jobs=1))
    assert fake.status[job] == "failed"
    assert "uploads" not in fake.calls
    assert "results" not in fake.calls
    assert fake.results == []
    error = fake.errors[job]
    message = fake.opened(error["id"], error["content"], "job-log")["message"]
    assert message.startswith("PayloadError: annotation ")
    assert message.endswith(
        "of output 'mask' is not a valid ygg.segmentation.labelmap@1 body: "
        "body/segments/0/value: 0 is less than the minimum of 1"
    )


def _reads_back(seen: list[bytes]) -> Any:
    def function(job: Job) -> None:
        (series,) = job.targets_as("series")
        seen.append(series.assets[0].read_bytes())
        copy(job)

    return function


@pytest.mark.parametrize("ignore_ranges", [False, True])
def test_a_download_cut_mid_chunk_resumes(tmp_path: Path, ignore_ranges: bool) -> None:
    """The connection drops twice inside a chunk: the runner asks for the rest with Range
    requests (or starts again when storage ignores them) and decrypts the same plaintext."""
    fake = FakeApi(cuts=[100_000, 50_000], ignore_ranges=ignore_ranges)
    job = fake.add_job(CONTENT, parameters=b'{"gain":1}')
    seen: list[bytes] = []
    run(runner(fake, _reads_back(seen), tmp_path).run(max_jobs=1))
    assert fake.status[job] == "succeeded"
    assert seen == [CONTENT]
    if ignore_ranges:
        assert fake.ranges == [None, "bytes=100000-", "bytes=50000-"]
    else:
        assert fake.ranges == [None, "bytes=100000-", "bytes=150000-"]
    (asset_id,) = fake.results[0]["assets"]
    assert fake.asset_plaintext(asset_id) == stand_in(CONTENT)


def test_resumes_are_bounded(tmp_path: Path) -> None:
    fake = FakeApi(cuts=[10_000] * 10)
    job = fake.add_job(CONTENT)
    ran: list[Job] = []
    run(runner(fake, ran.append, tmp_path, download_retries=2).run(max_jobs=1))
    assert ran == []
    assert fake.ranges == [None, "bytes=10000-", "bytes=20000-"]
    assert fake.status[job] == "failed"
    error = fake.errors[job]
    assert "ReadError" in fake.opened(error["id"], error["content"], "job-log")["message"]


def test_a_tampered_resume_does_not_decrypt(tmp_path: Path) -> None:
    """Bytes served after a resume are authenticated like the rest: a changed byte in the
    resumed part fails the job."""
    fake = FakeApi(cuts=[100_000])
    job = fake.add_job(CONTENT)
    url = next(u for u in fake.objects if u.count("/") == 3)
    tampered = bytearray(fake.objects[url])
    tampered[120_000] ^= 1
    original = fake.storage

    def storage(request: httpx2.Request) -> httpx2.Response:
        if request.headers.get("Range"):
            fake.objects[url] = bytes(tampered)
        return original(request)

    fake.storage = storage  # type: ignore[method-assign]
    ran: list[Job] = []
    run(runner(fake, ran.append, tmp_path).run(max_jobs=1))
    assert ran == []
    assert fake.status[job] == "failed"


def test_several_jobs_run_at_once(tmp_path: Path) -> None:
    """Two jobs at once in one runner: each waits for the other inside the function, which only
    returns if both run together; each keeps its own lease alive meanwhile."""
    fake = FakeApi()
    jobs = [fake.add_job(b"abc"), fake.add_job(b"defg")]
    barrier = threading.Barrier(2, timeout=10)
    beats: dict[str, int] = {}

    def heartbeat(body: dict[str, Any]) -> httpx2.Response | None:
        beats[str(body["lease"])] = beats.get(str(body["lease"]), 0) + 1
        return None

    fake.hooks["heartbeat"] = heartbeat

    def together(job: Job) -> None:
        barrier.wait()
        threading.Event().wait(1.5)
        copy(job)

    run(runner(fake, together, tmp_path, jobs=2).run(max_jobs=2))
    assert [fake.status[j] for j in jobs] == ["succeeded", "succeeded"]
    # The start and at least one heartbeat during the function, per lease.
    assert len(beats) == 2
    assert all(count >= 2 for count in beats.values())


def test_one_job_at_a_time_by_default(tmp_path: Path) -> None:
    fake = FakeApi()
    jobs = [fake.add_job(b"abc"), fake.add_job(b"defg")]
    active, peak = 0, 0
    lock = threading.Lock()

    def counted(job: Job) -> None:
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        threading.Event().wait(0.2)
        copy(job)
        with lock:
            active -= 1

    run(runner(fake, counted, tmp_path).run(max_jobs=2))
    assert [fake.status[j] for j in jobs] == ["succeeded", "succeeded"]
    assert peak == 1


def test_parallel_multipart_uploads(tmp_path: Path) -> None:
    """Parts go out ``transfers`` at a time (in any order); the object is whole."""
    fake = FakeApi(multipart=True)
    job = fake.add_job(CONTENT[:5000], parameters=b'{"gain":2}')
    run(runner(fake, copy, tmp_path, transfers=8).run(max_jobs=1))
    assert fake.status[job] == "succeeded"
    (asset_id,) = fake.results[0]["assets"]
    assert fake.asset_plaintext(asset_id) == stand_in(CONTENT[:5000] * 2)


def test_settings_are_bounded(tmp_path: Path) -> None:
    fake = FakeApi()
    for kwargs in ({"jobs": 0}, {"jobs": 65}, {"transfers": 0}, {"download_retries": -1}):
        with pytest.raises(ValueError):
            runner(fake, copy, tmp_path, **kwargs)


def test_a_trust_failure_in_one_job_stops_the_runner(tmp_path: Path) -> None:
    """A job that cannot be handled (its lease names another epoch, and the log read again is
    shorter than the pinned one) raises out of ``run``, after the other job finished."""
    fake = FakeApi()
    good = fake.add_job(b"abc")
    fake.add_job(b"defg")
    fake.queue[-1]["epoch"] = 9
    reads = 0

    def rolled_back(body: dict[str, Any]) -> httpx2.Response | None:
        nonlocal reads
        reads += 1
        return httpx2.Response(200, json={"entries": fake.log[:1]}) if reads > 1 else None

    fake.hooks["log"] = rolled_back
    with pytest.raises(TrustError, match="rolled back"):
        run(runner(fake, copy, tmp_path, jobs=2).run(max_jobs=2))
    assert fake.status[good] == "succeeded"
