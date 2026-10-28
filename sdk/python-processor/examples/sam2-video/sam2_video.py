"""SAM 2 video propagation: carries a reader's masks of video frames through the video.

The example of a **propagation** (contracts 1.41.0, `geometry/volume-v1.md` §6, architecture
§24): the descriptor's input ``prompt`` reads the masks of video frames already there (drafts
too), which the manifest binds to a labelmap task on videos. For each video of the job's series,
the masks are the prompts of `SAM 2.1 <https://github.com/facebookresearch/sam2>`_'s video
predictor, one object per label; it follows the objects ``frames`` frames before the first
prompt and after the last, and the job writes, on each frame the bound output task annotates
(its ``frameRate``) other than the prompts', one mask proposal with the labels found there
(``job.add_frame_mask``). A reader then starts from them on every frame at once ("Start from
this job's masks on n frames").

Where several masks of one frame are inputs (several readers), the one modified last is the
prompt. Labels are matched by ID: the output task must define the prompts' labels.

    ygg-processor run sam2_video:process --descriptor descriptor.json

The image (``Dockerfile``) holds the model's weights; ``SAM2_CHECKPOINT`` names them and
``SAM2_CONFIG`` (or the file ``SAM2_CONFIG_FILE``) the model's configuration. Frames are
decoded with PyAV into the job's working directory, which goes with it.
"""

from __future__ import annotations

import os
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from yggdrasil_processor import Job
from yggdrasil_processor.job import Annotation, Asset
from yggdrasil_processor.labelmap import Geometry, write_labelmap

OUTPUT = "masks"
INPUT = "prompt"


def annotation_frames(times: Sequence[float], rate: float | None) -> list[int]:
    """The frames a task annotates at ``rate`` frames per second (manifest ``frameRate``):
    annotated frame k is the first whose presentation time is at or after k / rate seconds;
    every frame without a rate. As the web app's ``annotationFrames``."""
    if not rate or rate <= 0:
        return list(range(len(times)))
    frames: list[int] = []
    frame = 0
    k = 0
    while frame < len(times):
        at = k / rate - 1e-6
        while frame < len(times) and times[frame] < at:
            frame += 1
        if frame >= len(times):
            break
        if not frames or frames[-1] != frame:
            frames.append(frame)
        k += 1
    return frames


@dataclass(frozen=True)
class Prompt:
    """A mask of one frame: per label ID, its pixels (row-major, ``width`` by ``height``)."""

    annotation: str
    frame: int
    masks: dict[str, bytes]


Tracker = Callable[
    [Path, int, int, Sequence[tuple[int, dict[int, bytes]]], str],
    Iterator[tuple[int, dict[int, bytes]]],
]
"""Follows objects through the JPEG frames of a folder (``{n}.jpg``, from 0): given the
frames' width and height, the prompts (frame, object ID → mask) and a device, yields each
frame's masks (frame, object ID → mask; 1 inside, 0 outside, row-major)."""


def decode(video: Asset, folder: Path, lo: int, hi: int | None) -> tuple[list[float], int, int]:
    """Decodes the video's frames in presentation order with PyAV: every frame's time (seconds
    from the first), and frames ``lo`` to ``hi`` written as ``folder/{n - lo}.jpg``. Returns
    the times and the frames' width and height."""
    import av

    times: list[float] = []
    width = height = 0
    folder.mkdir(parents=True, exist_ok=True)
    with av.open(str(video.path)) as container:
        stream = container.streams.video[0]
        for n, frame in enumerate(container.decode(stream)):
            time = float(frame.time) if frame.time is not None else float(n)
            times.append(time - times[0] if times else 0.0)
            width, height = frame.width, frame.height
            if n >= lo and (hi is None or n <= hi):
                frame.to_image().save(folder / f"{n - lo}.jpg", quality=95)
    return times, width, height


def model_config() -> str:
    """The SAM 2 model's configuration name: ``SAM2_CONFIG``, else the content of the file
    ``SAM2_CONFIG_FILE`` names (the image writes the one of the model it holds), else the tiny
    model's."""
    if config := os.environ.get("SAM2_CONFIG"):
        return config
    if path := os.environ.get("SAM2_CONFIG_FILE"):
        return Path(path).read_text(encoding="utf-8").strip()
    return "configs/sam2.1/sam2.1_hiera_t.yaml"


def sam2_tracker(
    folder: Path,
    width: int,
    height: int,
    prompts: Sequence[tuple[int, dict[int, bytes]]],
    device: str,
) -> Iterator[tuple[int, dict[int, bytes]]]:
    """SAM 2.1's video predictor on ``folder``, forwards from the first prompt, then
    backwards."""
    import numpy as np
    import torch
    from sam2.build_sam import build_sam2_video_predictor

    use = "cuda" if device == "gpu" and torch.cuda.is_available() else "cpu"
    predictor = build_sam2_video_predictor(
        model_config(),
        os.environ.get("SAM2_CHECKPOINT", "/opt/sam2/checkpoint.pt"),
        device=use,
    )
    with torch.inference_mode():
        state = predictor.init_state(
            video_path=str(folder), offload_video_to_cpu=True, async_loading_frames=True
        )
        for frame, masks in prompts:
            for obj, mask in masks.items():
                pixels = np.frombuffer(mask, dtype=np.uint8).reshape(height, width) > 0
                predictor.add_new_mask(state, frame, obj, pixels)
        for reverse in (False, True):
            for frame, ids, logits in predictor.propagate_in_video(state, reverse=reverse):
                yield (
                    int(frame),
                    {
                        int(obj): (logits[i, 0] > 0).cpu().numpy().astype(np.uint8).tobytes()
                        for i, obj in enumerate(ids)
                    },
                )


def prompts_of(job: Job, video: Asset) -> list[Prompt]:
    """The masks of ``video``'s frames among the inputs, one per frame (the one modified last),
    each label's pixels apart."""
    latest: dict[int, Annotation] = {}
    for annotation in job.inputs(INPUT, video):
        frame = annotation.frame
        if frame is None:
            continue
        kept = latest.get(frame)
        if kept is None or str(annotation.envelope.get("modified", "")) > str(
            kept.envelope.get("modified", "")
        ):
            latest[frame] = annotation
    prompts = []
    for frame, annotation in sorted(latest.items()):
        opened = job.read_labelmap(annotation)
        voxels = opened.labelmap.voxels
        values = voxels if opened.labelmap.datatype == "uint8" else memoryview(voxels).cast("H")
        masks: dict[str, bytearray] = {}
        for index, value in enumerate(values):
            label = opened.labels.get(value) if value else None
            if label is not None:
                masks.setdefault(label, bytearray(len(values)))[index] = 1
        if masks:
            prompts.append(Prompt(annotation.id, frame, {k: bytes(v) for k, v in masks.items()}))
    return prompts


def combine(masks: Mapping[int, bytes], size: int) -> bytes | None:
    """One frame's objects as one mask of their values (a later object wins a shared pixel);
    None when no object is there."""
    out = bytearray(size)
    found = False
    for value, mask in sorted(masks.items()):
        for index, inside in enumerate(mask[:size]):
            if inside:
                out[index] = value
                found = True
    return bytes(out) if found else None


def propagate(
    job: Job,
    video: Asset,
    prompts: Sequence[Prompt],
    *,
    labels: Sequence[str],
    rate: float | None,
    window: int,
    device: str,
    tracker: Tracker = sam2_tracker,
    decoder: Callable[[Asset, Path, int, int | None], tuple[list[float], int, int]] = decode,
) -> int:
    """Follows ``prompts`` through ``video`` and writes a mask on each annotated frame of the
    window other than the prompts'. Returns how many it wrote."""
    values = {label: n for n, label in enumerate(labels, start=1)}
    first, last = prompts[0].frame, prompts[-1].frame
    lo = max(0, first - window)
    folder = job.work_dir / f"frames-{video.id}"
    times, width, height = decoder(video, folder, lo, last + window)
    hi = min(len(times) - 1, last + window)
    given = [
        (p.frame - lo, {values[label]: mask for label, mask in p.masks.items() if label in values})
        for p in prompts
    ]
    given = [(frame, masks) for frame, masks in given if masks]
    if not given:
        job.log("no prompt holds a label the output task defines", level="warning")
        return 0
    wanted = set(annotation_frames(times, rate)) - {p.frame for p in prompts}
    wanted = {frame for frame in wanted if lo <= frame <= hi}
    grid = Geometry.pixel(width, height)
    segments = {value: label for label, value in values.items()}
    derived = [p.annotation for p in prompts]
    written: set[int] = set()
    for at, masks in tracker(folder, width, height, given, device):
        job.check()
        frame = at + lo
        if frame not in wanted or frame in written:
            continue
        combined = combine(masks, width * height)
        if combined is None:
            continue
        present = {v: segments[v] for v in sorted(set(combined)) if v in segments}
        job.add_frame_mask(
            OUTPUT, video, frame, write_labelmap(grid, combined), present, derived_from=derived
        )
        written.add(frame)
        job.progress(len(written) / max(1, len(wanted)), f"frame {frame + 1}")
    return len(written)


def videos_of(job: Job) -> Iterable[Asset]:
    for series in job.targets_as("series"):
        for asset in series.assets:
            if asset.meta and isinstance(asset.meta.get("video"), dict):
                yield asset


def process(job: Job) -> None:
    task: dict[str, Any] = job.task(OUTPUT)
    labels = [str(label["id"]) for label in task.get("config", {}).get("labels", [])]
    rate = task.get("frameRate")
    window = int(job.parameters.get("frames", 300))
    device = str(job.parameters.get("device", "gpu"))
    for video in videos_of(job):
        prompts = prompts_of(job, video)
        if not prompts:
            job.log("a video without a mask of any frame to start from", level="warning")
            continue
        count = propagate(
            job, video, prompts, labels=labels, rate=rate, window=window, device=device
        )
        job.log(f"{count} frames' masks from {len(prompts)} prompts", progress=1.0)
