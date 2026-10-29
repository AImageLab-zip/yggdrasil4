"""The E2E suite's test processor: writes the proposals a spec planned, through the SDK.

``FreshProject.propose`` (``apps/web/e2e/fresh.ts``) creates a job for a series and writes a plan
file; ``ygg-processor run e2e_proposals:propose --once`` then claims the job, and this function
adds what the plan lists, so the outputs go through the real processor API: sealed to the epoch
key, signed by the registered processor, uploaded and posted as results. The plan (JSON, at
``YGG_E2E_PLAN``)::

    {"outputs": [{"output": "organ", "target": {"kind": "series", "id": "…"},
                  "payload": {"body": {…"$asset"…}, "selector": {…}},
                  "asset": "<base64 bytes>"}]}

The asset, when an output has one, is uploaded for the output's target; ``"$asset"`` anywhere in
the payload stands for its ID. An output naming ``"frame"`` is a mask of that video frame. An
output with ``"segments"`` (``[[value, label], …]``) and no payload is a mask of its series written
with ``job.add_labelmap``, which counts each segment's voxels into the body.
"""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path
from typing import Any

from yggdrasil_processor import Job

ASSET = "$asset"


def _substitute(value: Any, asset: str | None) -> Any:
    if value == ASSET:
        if asset is None:
            raise ValueError("the plan names $asset for an output without an asset")
        return asset
    if isinstance(value, dict):
        return {key: _substitute(item, asset) for key, item in value.items()}
    if isinstance(value, list):
        return [_substitute(item, asset) for item in value]
    return value


def propose(job: Job) -> None:
    plan = json.loads(Path(os.environ["YGG_E2E_PLAN"]).read_text(encoding="utf-8"))
    for planned in plan["outputs"]:
        if "segments" in planned:
            (series,) = (s for s in job.targets_as("series") if s.id == planned["target"]["id"])
            job.add_labelmap(
                planned["output"],
                series,
                base64.b64decode(planned["asset"]),
                [(int(value), str(label)) for value, label in planned["segments"]],
            )
            continue
        asset: str | None = None
        if "asset" in planned:
            asset = job.add_asset(planned["target"], base64.b64decode(planned["asset"]))
        payload = _substitute(planned["payload"], asset)
        job.add_annotation(
            planned["output"],
            planned["target"],
            payload["body"],
            selector=payload.get("selector"),
            assets=[asset] if asset else [],
            frame=planned.get("frame"),
        )
    job.log(f"{len(plan['outputs'])} planned outputs", progress=1.0)
