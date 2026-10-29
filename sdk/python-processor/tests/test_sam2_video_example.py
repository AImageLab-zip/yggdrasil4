"""The SAM 2 video propagation example (`examples/sam2-video`) without its model: prompts read
from the masks of video frames, the window and annotated frames, and the masks it writes, with a
stand-in tracker and decoder (the image's PyAV and SAM 2 are not the SDK's dependencies)."""

from __future__ import annotations

import importlib.util
import json
import sys
import threading
from collections.abc import Iterator, Sequence
from pathlib import Path
from types import ModuleType
from typing import Any

from yggdrasil_processor import Job
from yggdrasil_processor.job import Annotation, Asset, Entity
from yggdrasil_processor.labelmap import Geometry, read_labelmap, write_labelmap

EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "sam2-video"
WIDTH, HEIGHT = 4, 3
GRID = Geometry.pixel(WIDTH, HEIGHT)


def example() -> ModuleType:
    spec = importlib.util.spec_from_file_location("sam2_video_example", EXAMPLE / "sam2_video.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Its dataclasses look their module up while they are made.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def column(x: int, value: int = 1) -> bytes:
    """A mask whose column ``x`` holds ``value``."""
    return bytes(value if i == x else 0 for _ in range(HEIGHT) for i in range(WIDTH))


def mask_annotation(id_: str, frame: int, asset: str, modified: str) -> Annotation:
    return Annotation(
        {
            "id": id_,
            "task": "organs@1",
            "type": "ygg.segmentation.labelmap@1",
            "target": {"kind": "asset", "id": "v"},
            "status": "draft",
            "frame": frame,
            "modified": modified,
        },
        {
            "body": {
                "mask": {"asset": asset, "encoding": "nifti+gzip"},
                "segments": [{"value": 2, "label": "liver"}, {"value": 1, "label": "unknown"}],
            },
            "selector": {"space": "pixel", "frame": frame},
        },
    )


def job(tmp_path: Path, rate: float | None) -> Job:
    descriptor = example_descriptor()
    video = Asset(
        "v",
        "s",
        tmp_path / "v.mp4",
        {"kind": "asset", "format": "mp4", "video": {"width": WIDTH, "height": HEIGHT}},
        data=b"mp4",
    )
    masks = {
        "m1": write_labelmap(GRID, column(0, 2)),
        "m2": write_labelmap(GRID, column(1, 2)),
        "m3": write_labelmap(GRID, column(3, 2)),
    }
    assets = {"v": video} | {
        name: Asset(name, "s", tmp_path / f"{name}.nii.gz", None, data=data)
        for name, data in masks.items()
    }
    series = Entity("series", "s", "st", {"kind": "series"}, modality="ygg.video@1")
    series.assets.append(video)
    labels = [{"id": "gallbladder"}, {"id": "liver"}]
    return Job(
        id="j",
        project="p",
        targets=[series.target],
        parameters={"frames": 3, "device": "cpu"},
        parameters_hash="",
        outputs={"masks": "organs@1"},
        descriptor=descriptor,
        manifest={
            "tasks": [
                {
                    "id": "organs",
                    "type": "ygg.segmentation.labelmap@1",
                    "level": "asset",
                    **({"frameRate": rate} if rate else {}),
                    "config": {"labels": labels},
                }
            ]
        },
        entities={"s": series},
        assets=assets,
        annotations=[
            # Two masks of frame 4: the one modified last is the prompt.
            mask_annotation("a1", 4, "m1", "2026-10-28T10:00:00Z"),
            mask_annotation("a2", 4, "m2", "2026-10-28T11:00:00Z"),
            mask_annotation("a3", 6, "m3", "2026-10-28T10:00:00Z"),
        ],
        work_dir=tmp_path,
        cancelled=threading.Event(),
        logger=lambda entry: None,
        input_tasks={"prompt": "organs"},
    )


def example_descriptor() -> dict[str, Any]:
    return dict(json.loads((EXAMPLE / "descriptor.json").read_text()))


def test_annotation_frames_follow_the_task_rate() -> None:
    module = example()
    times = [n / 10 for n in range(30)]
    assert module.annotation_frames(times, 1) == [0, 10, 20]
    assert module.annotation_frames(times[:4], None) == [0, 1, 2, 3]


def test_prompts_go_through_the_tracker_and_out_as_frame_masks(tmp_path: Path) -> None:
    module = example()
    current = job(tmp_path, rate=None)
    video = current.assets["v"]
    prompts = module.prompts_of(current, video)
    assert [(p.annotation, p.frame, sorted(p.masks)) for p in prompts] == [
        ("a2", 4, ["liver"]),
        ("a3", 6, ["liver"]),
    ]
    seen: dict[str, Any] = {}

    def decoder(
        asset: Asset, folder: Path, lo: int, hi: int | None
    ) -> tuple[list[float], int, int]:
        seen["window"] = (lo, hi)
        return [n * 0.5 for n in range(12)], WIDTH, HEIGHT

    def tracker(
        folder: Path,
        width: int,
        height: int,
        given: Sequence[tuple[int, dict[int, bytes]]],
        device: str,
    ) -> Iterator[tuple[int, dict[int, bytes]]]:
        seen["given"] = [(frame, sorted(masks)) for frame, masks in given]
        seen["device"] = device
        # The object (liver, value 2) one column right of frame 3 of the window's start; none
        # on the window's last frame.
        for at in range(seen["window"][0], 10):
            local = at - seen["window"][0]
            yield local, {2: column(at % WIDTH) if at != 9 else bytes(WIDTH * HEIGHT)}

    count = module.propagate(
        current,
        video,
        prompts,
        labels=["gallbladder", "liver"],
        rate=None,
        window=3,
        device="cpu",
        tracker=tracker,
        decoder=decoder,
    )
    # Frames 1 to 9 around the prompts on 4 and 6 (3 each way), the prompts' left out, the empty
    # frame 9 too.
    assert seen["window"] == (1, 9)
    assert seen["given"] == [(3, [2]), (5, [2])]
    assert seen["device"] == "cpu"
    written = current.output_annotations
    assert count == len(written) == 6
    assert [a.frame for a in written] == [1, 2, 3, 5, 7, 8]
    first = written[0]
    assert first.target == {"kind": "asset", "id": "v"}
    assert first.derived_from == ["a2", "a3"]
    assert first.payload["body"]["segments"] == [{"value": 2, "label": "liver", "voxels": 3}]
    (asset,) = (a for a in current.output_assets if a.id == first.assets[0])
    data = asset.source if isinstance(asset.source, bytes) else asset.source.read_bytes()
    assert read_labelmap(data, GRID).voxels == column(1, 2)


def test_a_task_rate_keeps_its_frames_only(tmp_path: Path) -> None:
    module = example()
    current = job(tmp_path, rate=1)
    video = current.assets["v"]

    def decoder(
        asset: Asset, folder: Path, lo: int, hi: int | None
    ) -> tuple[list[float], int, int]:
        return [n * 0.5 for n in range(12)], WIDTH, HEIGHT

    def tracker(*_: Any) -> Iterator[tuple[int, dict[int, bytes]]]:
        for local in range(9):
            yield local, {2: column(0)}

    module.propagate(
        current,
        video,
        module.prompts_of(current, video),
        labels=["liver"],
        rate=1,
        window=3,
        device="cpu",
        tracker=tracker,
        decoder=decoder,
    )
    # At 2 frames per second, one per second: frames 0, 2, 4, 6, 8; 4 and 6 are prompts, 0 lies
    # outside the window.
    assert [a.frame for a in current.output_annotations] == [2, 8]
