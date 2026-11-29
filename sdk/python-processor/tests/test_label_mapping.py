"""Label mappings of a project's pipeline (contracts 1.63.0, YGG1 1.14): a processor keeps
reading and writing its own label IDs, and the SDK translates them to and from the bound tasks'.
"""

from __future__ import annotations

import hashlib
import json
import threading
from pathlib import Path
from typing import Any

import pytest
from test_stacked import GEOMETRY, labelmap, mask

from yggdrasil_processor import Job
from yggdrasil_processor.crypto import LogState
from yggdrasil_processor.job import Asset, Entity, missing_labels
from yggdrasil_processor.labelmap import Geometry, read_labelmap
from yggdrasil_processor.trust import TrustError, check_pipeline

DESCRIPTOR: dict[str, Any] = {
    "inputs": {
        "level": "series",
        "modalities": ["ygg.volume@1"],
        "annotations": [
            {"id": "teeth", "type": "ygg.segmentation.labelmap@1", "labels": ["t", "r"]}
        ],
    },
    "outputs": [
        {"id": "structures", "type": "ygg.segmentation.labelmap@1", "labels": ["a", "b", "c"]}
    ],
}
MANIFEST: dict[str, Any] = {
    "tasks": [
        {
            "id": "anatomy",
            "type": "ygg.segmentation.labelmap@1",
            "config": {"labels": [{"id": "jaw"}, {"id": "skull"}]},
        }
    ]
}


def job(tmp_path: Path, **mappings: Any) -> Job:
    series = Entity("series", "s", "st", {"kind": "series", "geometry": GEOMETRY})
    return Job(
        id="j",
        project="p",
        targets=[series.target],
        parameters={},
        parameters_hash="",
        outputs={"structures": "anatomy@1"},
        descriptor=DESCRIPTOR,
        manifest=MANIFEST,
        entities={"s": series},
        assets={"m": Asset("m", "s", tmp_path / "m.nii.gz", None, data=mask({1: 3, 2: 2}))},
        annotations=[labelmap("a1", "teeth", "accepted", "m", {1: "tooth", 2: "root"})],
        work_dir=tmp_path,
        cancelled=threading.Event(),
        logger=lambda entry: None,
        input_tasks={"teeth": "teeth"},
        **mappings,
    )


def test_an_input_reads_the_processors_labels(tmp_path: Path) -> None:
    current = job(tmp_path, input_labels={"teeth": {"tooth": "t"}})
    [annotation] = current.inputs("teeth")
    opened = current.read_labelmap(annotation)
    # `root` is not mapped: left out of what the processor reads.
    assert opened.labels == {1: "t"}
    assert opened.counts() == {"t": 3}
    # Two task labels onto one: their voxels add up.
    merged = job(tmp_path, input_labels={"teeth": {"tooth": "t", "root": "t"}})
    assert merged.read_labelmap(annotation).counts() == {"t": 5}
    # Without a mapping, the task's labels pass as they are.
    assert job(tmp_path).read_labelmap(annotation).labels == {1: "tooth", 2: "root"}


def test_an_output_writes_the_tasks_labels(tmp_path: Path) -> None:
    current = job(tmp_path, output_labels={"structures": {"a": "jaw", "b": "jaw", "c": None}})
    series = current.entities["s"]
    current.add_labelmap("structures", series, mask({1: 3, 2: 2, 3: 1}), {1: "a", 2: "b", 3: "c"})
    [annotation] = current.output_annotations
    assert annotation.payload["body"]["segments"] == [{"value": 1, "label": "jaw", "voxels": 5}]
    [asset] = current.output_assets
    assert isinstance(asset.source, bytes)
    written = read_labelmap(asset.source, Geometry.from_json(GEOMETRY))
    # `b` joined `a`'s value and `c` was erased: values and labels stay unique.
    assert written.counts() == {1: 5}


def test_a_renaming_keeps_the_mask(tmp_path: Path) -> None:
    current = job(tmp_path, output_labels={"structures": {"a": "jaw", "b": "skull"}})
    source = mask({1: 3, 2: 2})
    current.add_labelmap("structures", current.entities["s"], source, {1: "a", 2: "b"})
    [annotation] = current.output_annotations
    assert [(s["value"], s["label"]) for s in annotation.payload["body"]["segments"]] == [
        (1, "jaw"),
        (2, "skull"),
    ]
    assert current.output_assets[0].source == source


def test_an_unmapped_label_the_task_lacks_is_refused(tmp_path: Path) -> None:
    current = job(tmp_path, output_labels={"structures": {"a": "jaw"}})
    with pytest.raises(ValueError, match="has no labels"):
        current.add_labelmap(
            "structures", current.entities["s"], mask({1: 1, 2: 1}), {1: "a", 2: "b"}
        )


def test_missing_labels_follow_the_mapping() -> None:
    bound = {"structures": "anatomy@1"}
    assert missing_labels(DESCRIPTOR, MANIFEST, bound) == {
        "structures": ("anatomy", ["a", "b", "c"])
    }
    mapped = {"structures": {"a": "jaw", "b": "skull", "c": None}}
    assert missing_labels(DESCRIPTOR, MANIFEST, bound, mapped) == {}
    assert missing_labels(DESCRIPTOR, MANIFEST, bound, {"structures": {"a": "jaw"}}) == {
        "structures": ("anatomy", ["b", "c"])
    }


def _state(text: str) -> LogState:
    return LogState(
        "p",
        bytes(32),
        1,
        bytes(32),
        pipeline=(1, hashlib.sha256(text.encode()).digest()),
        pipelines={1: hashlib.sha256(text.encode()).digest()},
    )


def test_the_pipeline_is_checked_against_the_signed_log() -> None:
    text = json.dumps({"pipelineVersion": 1, "steps": []})
    assert check_pipeline(_state(text), 1, {"version": 1, "text": text}) == {
        "pipelineVersion": 1,
        "steps": [],
    }
    with pytest.raises(TrustError, match="SHA-256"):
        check_pipeline(_state(text), 1, {"version": 1, "text": text + " "})
    with pytest.raises(TrustError, match="current version"):
        check_pipeline(_state(text), 1, None)
