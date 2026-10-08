"""TotalSegmentator (https://github.com/wasserth/TotalSegmentator) as a Yggdrasil processor: the
reference processor of the MVP (architecture §15, deviation 5).

For each target CT series it writes the series as NIfTI on its canonical geometry, runs one
TotalSegmentator task in this process, and posts one labelmap of the structures the bound task
defines as labels, named as TotalSegmentator's classes. Other structures are left out. The task
follows from the descriptor the processor runs with (``TASKS``): ``descriptor.json`` runs
``total`` (``--fast`` by default), ``descriptor-craniofacial.json`` runs
``craniofacial_structures`` (mandible, teeth, skull, sinuses). Weights come with the Docker image
(see ``Dockerfile`` and ``README.md``); usage statistics are switched off there.

    ygg-processor run totalseg_processor:process --descriptor descriptor.json
"""

from __future__ import annotations

from typing import Any

import numpy as np

from yggdrasil_processor import Job
from yggdrasil_processor.volumes import aligned, labelmap_bytes, load_series, to_nifti

OUTPUT = "structures"

TASKS = {
    "ygg.totalsegmentator": "total",
    "ygg.totalsegmentator.craniofacial": "craniofacial_structures",
}
"""TotalSegmentator's task for each descriptor ID."""

SUBSETS = {"total"}
"""Tasks that take ``roi_subset`` (and ``fast``): only the bound labels are predicted."""


def process(job: Job) -> None:
    # Imported here: torch takes seconds to load, and only jobs need it.
    from totalsegmentator.config import set_config_key, setup_totalseg
    from totalsegmentator.map_to_binary import class_map
    from totalsegmentator.python_api import totalsegmentator

    # No usage statistics leave the processor, wherever it runs (the image also sets this).
    setup_totalseg()
    set_config_key("send_usage_stats", False)

    task = TASKS.get(str(job.descriptor.get("id")))
    if task is None:
        raise ValueError(f"no TotalSegmentator task for descriptor {job.descriptor.get('id')!r}")
    classes: dict[int, str] = class_map[task]
    labels = {label["id"] for label in job.task(OUTPUT).get("config", {}).get("labels", [])}
    wanted = {value: name for value, name in classes.items() if name in labels}
    if not wanted:
        raise ValueError("the bound task defines none of TotalSegmentator's class names as labels")
    targets = job.targets_as("series")
    for done, series in enumerate(targets, start=1):
        job.check()
        volume = load_series(series, job)
        job.log(f"series {done} of {len(targets)}: segmenting", progress=(done - 1) / len(targets))
        source = to_nifti(volume, job.work_dir / f"{series.id}.nii.gz")
        options: dict[str, Any] = {}
        if task in SUBSETS:
            options = {"fast": bool(job.parameters["fast"]), "roi_subset": sorted(wanted.values())}
        result: Any = totalsegmentator(
            source,
            None,
            ml=True,
            task=task,
            device=str(job.parameters["device"]),
            quiet=True,
            **options,
        )
        segmentation = aligned(result, volume.geometry)
        mask = np.where(np.isin(segmentation, list(wanted)), segmentation, 0)
        present = {int(v) for v in np.unique(mask)} - {0}
        job.log(
            f"series {done} of {len(targets)}: {len(present)} of {len(wanted)} structures found",
            progress=done / len(targets),
        )
        segments = {value: wanted[value] for value in sorted(present)}
        job.add_labelmap(OUTPUT, series, labelmap_bytes(volume.geometry, mask), segments)
