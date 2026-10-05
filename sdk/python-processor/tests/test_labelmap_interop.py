"""Live cross-check: the web app's labelmap reader (`@yggdrasil/cornerstone/labelmap`) reads what
the SDK writes, and its writer produces the same NIfTI bytes for the same mask.

Needs Node.js and ``pnpm install``; skipped without them unless ``YGG_REQUIRE_INTEROP=1``.
"""

from __future__ import annotations

import gzip
import json
import math
import os
import shutil
import struct
import subprocess
from pathlib import Path
from typing import Any

import pytest

from yggdrasil_processor.labelmap import Geometry, write_labelmap

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "packages" / "cornerstone" / "scripts" / "labelmap-interop.ts"
NODE = shutil.which("node")


def _typescript(cases: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if NODE is None or not (ROOT / "packages" / "cornerstone" / "node_modules").is_dir():
        reason = "needs Node.js and pnpm install"
        if os.environ.get("YGG_REQUIRE_INTEROP") == "1":
            pytest.fail(reason)
        pytest.skip(reason)
    result = subprocess.run(  # noqa: S603 - fixed script, trusted input
        [NODE, str(SCRIPT)],
        input=json.dumps(cases),
        capture_output=True,
        text=True,
        check=True,
        timeout=120,
        cwd=SCRIPT.parent,
    )
    output: list[dict[str, Any]] = json.loads(result.stdout)
    return output


def test_typescript_reads_and_writes_the_same_labelmaps() -> None:
    a = math.radians(33)
    geometries = [
        Geometry(
            (6, 5, 4), (0.5, 0.75, 3.0), (10.0, -20.0, 5.5), ((1, 0, 0), (0, 1, 0), (0, 0, 1))
        ),
        Geometry(
            (4, 3, 2),
            (1.2, 1.2, 4.0),
            (-100.25, 40.0, -12.0),
            ((math.cos(a), 0.0, math.sin(a)), (0.0, 1.0, 0.0), (math.sin(a), 0.0, -math.cos(a))),
        ),
    ]
    cases, expected = [], []
    for geometry, wide in [(geometries[0], False), (geometries[1], True)]:
        values = [(n * 37) % (700 if wide else 4) for n in range(geometry.voxels)]
        voxels = struct.pack(f"<{len(values)}{'H' if wide else 'B'}", *values)
        data = write_labelmap(geometry, voxels, "uint16" if wide else "uint8")
        cases.append(
            {"geometry": geometry.to_json(), "wide": wide, "values": values, "file": data.hex()}
        )
        expected.append((values, gzip.decompress(data).hex()))
    for result, (values, nifti) in zip(_typescript(cases), expected, strict=True):
        assert result["read"] == values
        assert result["written"] == nifti
