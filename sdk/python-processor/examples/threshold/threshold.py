"""Threshold segmentation: labels every voxel above a threshold, one labelmap per series.

The CPU example processor of the SDK, which the end-to-end tests run. Its descriptor
(``descriptor.json``) reads volume series one job per series, writes the ``mask`` output and takes
one parameter, ``threshold`` (300 by default, in the series' stored units: HU for CT).

    ygg-processor run threshold:process --descriptor descriptor.json
"""

from __future__ import annotations

from yggdrasil_processor import Job
from yggdrasil_processor.volumes import labelmap_bytes, load_series

LABEL = "foreground"
"""The label the descriptor's output declares; the bound task must define it."""


def process(job: Job) -> None:
    threshold = float(job.parameters["threshold"])
    targets = job.targets_as("series")
    for done, series in enumerate(targets, start=1):
        job.check()
        volume = load_series(series, job)
        mask = (volume.data > threshold).astype("uint8")
        count = int(mask.sum())
        job.log(
            f"series {done} of {len(targets)}: {count} voxels above {threshold:g}",
            progress=done / len(targets),
        )
        segments = {1: LABEL} if count else {}
        job.add_labelmap("mask", series, labelmap_bytes(volume.geometry, mask), segments)
