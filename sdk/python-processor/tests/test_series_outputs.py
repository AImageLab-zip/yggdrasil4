"""Derived series from the SDK (architecture §39): ``job.add_series`` against the fake API.

The real server runs the same flow in `apps/api/tests/test_processor_sdk.py`.
"""

from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fake_api import DESCRIPTOR, STORAGE, FakeApi

from yggdrasil_processor import Job, Runner
from yggdrasil_processor.crypto import (
    BoundContext,
    decrypt_asset,
    open_bound_object,
    open_key,
)
from yggdrasil_processor.trust import TrustError, check_derivation

PROJECTION: dict[str, Any] = {
    **DESCRIPTOR,
    "outputs": [
        *DESCRIPTOR["outputs"],
        {"id": "pano", "kind": "series", "modality": "ygg.image2d@1", "formats": ["png"]},
    ],
}
PROJECTION_BYTES = json.dumps(PROJECTION).encode()
PNG = {"format": "png", "mediaType": "image/png", "image": {"width": 2, "height": 1}}


def runner(fake: FakeApi, function: Any, tmp_path: Path) -> Runner:
    http = httpx2.AsyncClient(transport=fake.transport(), base_url="https://api.test")
    return Runner(
        function,
        processor_id=fake.processor_id,
        token=fake.token,
        keys=fake.keys,
        descriptor=PROJECTION_BYTES,
        state_path=tmp_path / "trust.json",
        api=http,
        work_dir=tmp_path,
        wait=0,
        root=fake.root,
    )


def bound(fake: FakeApi, job: str) -> None:
    """The lease binds the series output to a modality entry, as the server sends it."""
    lease = next(lease for lease in fake.queue if lease["job"] == job)
    lease["outputs"].append({"output": "pano", "modality": "pano", "plugin": "ygg.image2d@1"})
    fake.step_outputs.append({"output": "pano", "modality": "pano"})


def opened(fake: FakeApi, object_id: str, sealed_key: str, content: str, context: Any) -> Any:
    key = open_key(
        bytes(fake.epochs[1]),
        base64.b64decode(sealed_key),
        purpose="object-key",
        subject_id=object_id,
        epoch=1,
    )
    return key, json.loads(
        open_bound_object(key, base64.b64decode(content), context, object_id=object_id)
    )


def test_a_job_writes_a_derived_series(tmp_path: Path) -> None:
    fake = FakeApi(descriptor=PROJECTION_BYTES)
    job_id = fake.add_job(b"voxels" * 100)
    bound(fake, job_id)
    seen: dict[str, Any] = {}

    def project(job: Job) -> None:
        (series,) = job.targets_as("series")
        derived = job.add_series(series, "pano", {"description": "MIP", "kind": "ignored"})
        seen["source"], seen["study"] = series.id, series.parent
        seen["asset"] = derived.add_asset(b"\x89PNG pixels", PNG)
        with pytest.raises(ValueError, match="writes"):
            derived.add_asset(b"jpeg", {**PNG, "format": "jpeg"})
        with pytest.raises(KeyError):
            job.add_series(series, "mask")

    asyncio.run(runner(fake, project, tmp_path).run(max_jobs=1))
    assert fake.status[job_id] == "succeeded"
    ((series_id, item),) = fake.series.items()
    assert (item["output"], item["source"]) == ("pano", seen["source"])
    # The metadata: signed as `entity-meta` (YGG1 1.8), bound to the source's study.
    meta = base64.b64decode(item["meta"])
    fake.verify("entity-meta", series_id, item, meta)
    _, document = opened(
        fake,
        series_id,
        item["sealedKey"],
        item["meta"],
        BoundContext.entity_meta(fake.project, "series", seen["study"]),
    )
    assert document == {
        "kind": "series",
        "description": "MIP",
        "derivedFrom": {"series": seen["source"], "processor": fake.processor_id, "job": job_id},
    }
    # Its asset: under its own key, with its metadata bound to the derived series and signed.
    entry = fake.uploaded[seen["asset"]]
    assert entry["target"] == {"kind": "series", "id": series_id}
    asset_meta = base64.b64decode(entry["meta"])
    fake.verify(
        "entity-meta", seen["asset"], {**entry, "signature": entry["metaSignature"]}, asset_meta
    )
    key, asset_document = opened(
        fake,
        seen["asset"],
        entry["sealedKey"],
        entry["meta"],
        BoundContext.entity_meta(fake.project, "asset", series_id),
    )
    assert asset_document == {"kind": "asset", **PNG}
    container = fake.objects[f"{STORAGE}/upload/{seen['asset']}"]
    assert decrypt_asset(key, seen["asset"], container) == b"\x89PNG pixels"
    # Created before its assets were uploaded.
    assert fake.calls.index("series") < fake.calls.index("uploads")
    assert "uploading 1 derived series, 1 assets and 0 results" in fake.messages()


def test_derivations_are_the_signed_ones() -> None:
    series = {"kind": "series", "id": "s", "derivedFrom": "a", "writtenBy": {"processor": "p"}}
    check_derivation(series, {"derivedFrom": {"series": "a", "processor": "p", "job": "j"}}, True)
    with pytest.raises(TrustError):  # Another source than the lease states.
        check_derivation(
            series, {"derivedFrom": {"series": "b", "processor": "p", "job": "j"}}, True
        )
    with pytest.raises(TrustError):  # Signed, but naming none.
        check_derivation(series, {"kind": "series"}, True)
    with pytest.raises(TrustError):  # A derivation no processor signed.
        check_derivation({"kind": "series", "id": "s"}, {"derivedFrom": {"series": "a"}}, False)
    check_derivation({"kind": "series", "id": "s"}, {"kind": "series"}, False)
