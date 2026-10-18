"""Volume projection: one 2D picture per volume series, written as a derived series.

The example processor of derived series (spec §10, architecture §39). Its descriptor
(``descriptor.json``) reads volume series one job per series and writes the ``projection``
output: a new series of ``ygg.image2d@1`` holding one PNG, next to the volume it came from. Run on
upload (its manifest entry's trigger), it turns every scan into a radiograph-like picture, and the
processors that read pictures then run on that in turn (chaining).

Parameters:

- ``mode``: ``mip`` (the maximum along each ray, the default), ``mean`` (their average, a
  radiograph-like ray sum) or ``panoramic`` (a dental panoramic-style picture: the maximum
  through a horseshoe-shaped band of each axial plane, unrolled along the band);
- ``view``: the direction of the rays for ``mip`` and ``mean``: ``frontal`` (anterior to
  posterior, the default), ``lateral`` (left to right) or ``axial`` (superior to inferior).

    ygg-processor run projection:process --descriptor descriptor.json --root <project root>

Everything here runs on the processor's machine, on the decrypted series; the SDK encrypts and
signs the picture and its metadata before they leave.
"""

from __future__ import annotations

import math
import struct
import zlib
from typing import Any

import numpy as np

from yggdrasil_processor import Job
from yggdrasil_processor.volumes import Volume, load_series

OUTPUT = "projection"
"""The descriptor's series output; the manifest binds it to a modality entry of ygg.image2d@1."""


def process(job: Job) -> None:
    mode = str(job.parameters.get("mode", "mip"))
    view = str(job.parameters.get("view", "frontal"))
    targets = job.targets_as("series")
    for done, series in enumerate(targets, start=1):
        job.check()
        lps = canonical(load_series(series, job))
        if mode == "panoramic":
            picture = panoramic(lps)
            description = "Panoramic-style projection"
        else:
            picture = project(lps, view, mode)
            kind = "Maximum-intensity" if mode == "mip" else "Mean"
            description = f"{kind} projection, {view}"
        height, width = picture.shape
        derived = job.add_series(series, OUTPUT, {"description": description})
        derived.add_asset(
            write_png(to_bytes(picture)),
            {
                "format": "png",
                "mediaType": "image/png",
                "image": {"width": int(width), "height": int(height)},
            },
        )
        job.log(
            f"series {done} of {len(targets)}: a {width}x{height} picture",
            progress=done / len(targets),
        )


def canonical(volume: Volume) -> Any:
    """The volume's voxels with their axes in patient order (left, posterior, superior), each
    increasing towards that side: the array axis closest to each patient axis, flipped when it
    runs the other way (volume-v1.md §2: row i of the direction matrix is array axis i)."""
    directions = np.asarray(volume.geometry.direction, dtype=float).reshape(3, 3)
    data = np.asarray(volume.data, dtype=np.float32)
    if data.ndim == 4:  # A series of several volumes: the first.
        data = data[..., 0]
    order = [int(np.argmax(np.abs(directions[:, axis]))) for axis in range(3)]
    if len(set(order)) != 3:
        order = [0, 1, 2]
    data = np.transpose(data, order)
    for axis, source in enumerate(order):
        if directions[source, axis] < 0:
            data = np.flip(data, axis)
    return data


def project(lps: Any, view: str, mode: str) -> Any:
    """``lps`` projected along the view's axis, as a radiograph is shown: superior at the top,
    the patient's right on the viewer's left (frontal), anterior on the left (lateral), anterior
    at the top (axial)."""
    axis = {"lateral": 0, "frontal": 1, "axial": 2}[view]
    flat = lps.max(axis=axis) if mode == "mip" else lps.mean(axis=axis)
    if view == "frontal":  # (L, S)
        return np.ascontiguousarray(flat.T[::-1, :])
    if view == "lateral":  # (P, S)
        return np.ascontiguousarray(flat.T[::-1, ::-1])
    return np.ascontiguousarray(flat.T)  # axial: (L, P)


def panoramic(lps: Any, *, samples: int = 512, thickness: int = 15) -> Any:
    """A panoramic-style picture: for each axial plane, the maximum through a band around a
    horseshoe (the anterior half of an ellipse), unrolled from the patient's right to left."""
    nx, ny, nz = lps.shape
    cx, cy = (nx - 1) / 2, ny * 0.55
    rx, ry = nx * 0.32, ny * 0.35
    angles = np.linspace(0.0, math.pi, samples)
    out = np.full((nz, samples), -np.inf, dtype=np.float32)
    for offset in range(-(thickness // 2), thickness // 2 + 1):
        x = np.clip(np.rint(cx - (rx + offset) * np.cos(angles)), 0, nx - 1).astype(int)
        y = np.clip(np.rint(cy - (ry + offset) * np.sin(angles)), 0, ny - 1).astype(int)
        out = np.maximum(out, lps[x, y, :].T)
    return np.ascontiguousarray(out[::-1, :])


def to_bytes(picture: Any) -> Any:
    """8-bit grey levels between the 1st and 99.5th percentiles."""
    low, high = (float(v) for v in np.percentile(picture, [1.0, 99.5]))
    if not (math.isfinite(low) and math.isfinite(high)) or high <= low:
        return np.zeros(picture.shape, dtype=np.uint8)
    scaled = (np.clip(picture, low, high) - low) / (high - low) * 255.0
    return np.rint(scaled).astype(np.uint8)


def write_png(grey: Any) -> bytes:
    """An 8-bit greyscale PNG (no interlace), with the standard library only."""
    height, width = grey.shape
    rows = b"".join(b"\x00" + grey[row].tobytes() for row in range(height))

    def chunk(kind: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(kind + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", crc)

    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows, 6))
        + chunk(b"IEND", b"")
    )
