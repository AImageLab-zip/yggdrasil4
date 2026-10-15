"""Masks and pictures from public data for the landing page (`landing-screenshots.spec.ts`).

Run by the spec as ``uv run --with scipy python apps/web/e2e/landing-data.py <command> …``:

``lungs <dicom dir> <geometry.json> <out>``
    The lungs of a chest CT as raw uint8 voxels in the order of the series geometry the server
    recorded (i fastest): 1 the right lung, 2 the left, 0 elsewhere. Air below -400 HU that does
    not touch the image border, its two largest parts, with holes (vessels, nodules) filled per
    slice: a processor's plausible proposal.
``outline <photo> <points>``
    A dermoscopy lesion's outline, as JSON pixel coordinates (a closed ring of ``points``): the
    largest dark region away from the border, traced as a star around its centre.
``slice <dicom dir> <z> <out.png>``
    The axial slice nearest ``z`` (mm) in a lung window, for the privacy diagram.
``one-study <out dir> <dicom dir>=<description> …``
    Copies of DICOM series as one study: every file gets the first series' StudyInstanceUID, and
    each series the description given (which the upload matches to a manifest sequence). UPENN-GBM
    files one MRI exam's co-registered sequences under a study each.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pydicom
from PIL import Image
from scipy import ndimage


def ct_slices(folder: Path) -> list[pydicom.Dataset]:
    slices = [pydicom.dcmread(p) for p in sorted(folder.iterdir()) if p.is_file()]
    return sorted(slices, key=lambda s: float(s.ImagePositionPatient[2]))


def hounsfield(ds: pydicom.Dataset) -> np.ndarray:
    return ds.pixel_array.astype(np.float32) * float(ds.RescaleSlope) + float(ds.RescaleIntercept)


def lungs(folder: Path, geometry_file: Path, out: Path) -> None:
    geometry = json.loads(geometry_file.read_text())
    size_i, size_j, size_k = geometry["dimensions"]
    origin = np.array(geometry["origin"], dtype=np.float64)
    spacing = geometry["spacing"]
    direction = np.array(geometry["direction"], dtype=np.float64)
    hu = np.full((size_k, size_j, size_i), -1024.0, dtype=np.float32)
    for ds in ct_slices(folder):
        # Axial slices on the series grid: the rows and columns are the geometry's i and j axes.
        offset = np.array([float(v) for v in ds.ImagePositionPatient]) - origin
        i0, j0, k = (round(float(offset @ direction[a]) / spacing[a]) for a in range(3))
        if (i0, j0) != (0, 0) or not 0 <= k < size_k:
            raise SystemExit(f"{ds.filename}: off the series grid")
        hu[k] = hounsfield(ds)
    air = hu < -400
    labels, _ = ndimage.label(air)
    border = np.unique(
        np.concatenate(
            [labels[:, 0], labels[:, -1], labels[:, :, 0].ravel(), labels[:, :, -1].ravel()],
            axis=None,
        )
    )
    sizes = ndimage.sum(air, labels, index=np.arange(labels.max() + 1))
    sizes[border] = 0
    sizes[0] = 0
    keep = np.isin(labels, np.argsort(sizes)[-2:]) & (sizes[labels] > 0)
    for k in range(size_k):
        keep[k] = ndimage.binary_fill_holes(ndimage.binary_closing(keep[k], iterations=2))
    # i runs along +x, which in LPS points to the patient's left.
    columns = np.nonzero(keep.any(axis=(0, 1)))[0]
    middle = (columns.min() + columns.max()) // 2
    voxels = np.zeros_like(keep, dtype=np.uint8)
    voxels[:, :, :middle][keep[:, :, :middle]] = 1
    voxels[:, :, middle:][keep[:, :, middle:]] = 2
    out.write_bytes(voxels.tobytes())


def outline(photo: Path, points: int) -> None:
    grey = np.asarray(Image.open(photo).convert("L"), dtype=np.float32)
    smooth = ndimage.gaussian_filter(grey, 4)
    # Otsu's threshold on the smoothed image.
    histogram, edges = np.histogram(smooth, bins=256)
    weights = np.cumsum(histogram)
    means = np.cumsum(histogram * edges[:-1])
    between = (means[-1] * weights - means * weights[-1]) ** 2 / (
        weights * (weights[-1] - weights) + 1e-9
    )
    dark = smooth < edges[np.argmax(between)]
    labels, count = ndimage.label(dark)
    border = np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))
    sizes = ndimage.sum(dark, labels, index=np.arange(count + 1))
    sizes[border] = 0
    sizes[0] = 0
    lesion = ndimage.binary_fill_holes(labels == int(np.argmax(sizes)))
    rows, columns = np.nonzero(lesion)
    cy, cx = rows.mean(), columns.mean()
    ring = []
    for angle in np.linspace(0, 2 * np.pi, points, endpoint=False):
        radius = 0.0
        while True:
            y, x = cy + (radius + 1) * np.sin(angle), cx + (radius + 1) * np.cos(angle)
            if (
                not (0 <= y < lesion.shape[0] and 0 <= x < lesion.shape[1])
                or not lesion[int(y), int(x)]
            ):
                break
            radius += 1
        ring.append([round(cx + radius * np.cos(angle), 1), round(cy + radius * np.sin(angle), 1)])
    ring.append(ring[0])
    print(json.dumps(ring))


def axial_slice(folder: Path, z: float, out: Path) -> None:
    ds = min(ct_slices(folder), key=lambda s: abs(float(s.ImagePositionPatient[2]) - z))
    grey = np.clip((hounsfield(ds) + 600) / 1500 + 0.5, 0, 1) * 255
    Image.fromarray(grey.astype(np.uint8)).save(out)


def one_study(out: Path, series: list[str]) -> None:
    study_uid = None
    for index, spec in enumerate(series):
        folder, description = spec.split("=", 1)
        target = out / f"{index}"
        target.mkdir(parents=True, exist_ok=True)
        for path in sorted(Path(folder).iterdir()):
            ds = pydicom.dcmread(path)
            study_uid = study_uid or ds.StudyInstanceUID
            ds.StudyInstanceUID = study_uid
            ds.SeriesDescription = description
            ds.save_as(target / path.name)


if __name__ == "__main__":
    command, *args = sys.argv[1:]
    if command == "lungs":
        lungs(Path(args[0]), Path(args[1]), Path(args[2]))
    elif command == "outline":
        outline(Path(args[0]), int(args[1]))
    elif command == "slice":
        axial_slice(Path(args[0]), float(args[1]), Path(args[2]))
    elif command == "one-study":
        one_study(Path(args[0]), args[1:])
    else:
        raise SystemExit(f"unknown command {command}")
