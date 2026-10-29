"""Series as arrays (`yggdrasil_processor.volumes`, the `volumes` extra)."""

from __future__ import annotations

import gzip
import math
import random
import threading
from pathlib import Path
from typing import Any

import pytest

np = pytest.importorskip("numpy")
nib: Any = pytest.importorskip("nibabel")
pydicom: Any = pytest.importorskip("pydicom")

from yggdrasil_processor.job import Asset, Entity  # noqa: E402
from yggdrasil_processor.labelmap import read_labelmap  # noqa: E402
from yggdrasil_processor.volumes import (  # noqa: E402
    VolumeError,
    labelmap_bytes,
    load_series,
    read_aligned,
    to_nifti,
)


def series(geometry: dict[str, Any], assets: list[Asset]) -> Entity:
    entity = Entity("series", "s", "st", {"kind": "series", "geometry": geometry})
    entity.assets.extend(assets)
    return entity


def nifti_geometry(shape: tuple[int, ...], affine: Any) -> dict[str, Any]:
    flip = np.array([-1.0, -1.0, 1.0])
    spacing = [float(np.linalg.norm(affine[:3, a])) for a in range(3)]
    return {
        "dimensions": list(shape),
        "spacing": spacing,
        "origin": list(flip * affine[:3, 3]),
        "direction": [list(flip * affine[:3, a] / spacing[a]) for a in range(3)],
    }


def test_nifti_series_round_trip(tmp_path: Path) -> None:
    data = np.arange(4 * 3 * 2, dtype=np.int16).reshape((4, 3, 2))
    affine = np.array([[0, -0.8, 0, 10], [0.9, 0, 0, -5], [0, 0, 2.5, 3], [0, 0, 0, 1]], float)
    path = tmp_path / "in.nii.gz"
    nib.save(nib.Nifti1Image(data, affine), str(path))
    geometry = nifti_geometry(data.shape, affine)
    volume = load_series(
        series(geometry, [Asset("a", "s", path, {"kind": "asset", "format": "nifti"})])
    )
    assert np.array_equal(volume.data, data)
    mask = (volume.data > 10).astype(np.uint8)
    labelmap = read_labelmap(labelmap_bytes(volume.geometry, mask), volume.geometry)
    assert labelmap.voxels == mask.tobytes(order="F")
    wide = labelmap_bytes(volume.geometry, mask.astype(np.uint16) * 300)
    assert read_labelmap(wide, volume.geometry).values() == {300}
    out = to_nifti(volume, tmp_path / "out.nii.gz")
    assert np.array_equal(read_aligned(out, volume.geometry), data)
    moved = {**geometry, "origin": [geometry["origin"][0] + 1, *geometry["origin"][1:]]}
    with pytest.raises(VolumeError, match="geometry"):
        load_series(series(moved, [Asset("a", "s", path, {"kind": "asset", "format": "nifti"})]))
    with pytest.raises(VolumeError, match="the mask is"):
        labelmap_bytes(volume.geometry, mask[:, :, :1])


def dicom(path: Path, position: list[float], pixels: Any, orientation: list[float]) -> None:
    meta = pydicom.dataset.FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
    meta.MediaStorageSOPInstanceUID = pydicom.uid.generate_uid()
    meta.TransferSyntaxUID = pydicom.uid.ExplicitVRLittleEndian
    ds = pydicom.dataset.FileDataset(str(path), {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.Modality = "CT"
    ds.Rows, ds.Columns = pixels.shape
    ds.PixelSpacing = [0.6, 0.7]
    ds.ImageOrientationPatient = orientation
    ds.ImagePositionPatient = position
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.RescaleSlope = 1
    ds.RescaleIntercept = -1024
    ds.PixelData = pixels.astype(np.uint16).tobytes()
    ds.save_as(str(path), enforce_file_format=True)


def test_dicom_series_sorted_along_the_normal(tmp_path: Path) -> None:
    a = math.radians(20)
    row, column = [math.cos(a), math.sin(a), 0.0], [0.0, 0.0, -1.0]
    normal = np.cross(row, column)
    rows, columns, count = 3, 4, 5
    assets, expected = [], np.zeros((columns, rows, count))
    order = list(range(count))
    random.Random(4).shuffle(order)  # noqa: S311 (a test order)
    for k in order:
        pixels = np.arange(rows * columns).reshape((rows, columns)) + 100 * k
        position = list(np.array([5.0, -3.0, 7.0]) + 2.5 * k * normal)
        path = tmp_path / f"{k}.dcm"
        dicom(path, position, pixels, row + column)
        expected[:, :, k] = pixels.T - 1024
        assets.append(Asset(f"a{k}", "s", path, {"kind": "asset", "format": "dicom"}))
    geometry = {
        "dimensions": [columns, rows, count],
        "spacing": [0.7, 0.6, 2.5],
        "origin": [5.0, -3.0, 7.0],
        "direction": [row, column, list(normal)],
    }
    volume = load_series(series(geometry, assets))
    assert np.array_equal(volume.data, expected)
    with pytest.raises(VolumeError, match="dimensions"):
        load_series(series({**geometry, "dimensions": [columns, rows, count + 1]}, assets))


def test_threshold_example(tmp_path: Path) -> None:
    import importlib.util

    root = Path(__file__).resolve().parents[1] / "examples" / "threshold"
    spec = importlib.util.spec_from_file_location("threshold_example", root / "threshold.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    data = np.zeros((6, 5, 4), dtype=np.int16)
    data[1:3, 1:4, 2] = 500
    affine = np.diag([1.0, 1.0, 2.0, 1.0])
    path = tmp_path / "ct.nii.gz"
    nib.save(nib.Nifti1Image(data, affine), str(path))
    target = series(
        nifti_geometry(data.shape, affine),
        [Asset("a", "s", path, {"kind": "asset", "format": "nifti"})],
    )
    from yggdrasil_processor.job import Job

    lines: list[dict[str, Any]] = []
    job = Job(
        id="j",
        project="p",
        targets=[target.target],
        parameters={"threshold": 300},
        parameters_hash="",
        outputs={"mask": "mask@1"},
        descriptor={"outputs": [{"id": "mask", "type": "ygg.segmentation.labelmap@1"}]},
        manifest={"tasks": [{"id": "mask", "config": {"labels": [{"id": "foreground"}]}}]},
        entities={"s": target},
        assets={},
        annotations=[],
        work_dir=tmp_path,
        cancelled=threading.Event(),
        logger=lines.append,
    )
    module.process(job)
    (asset,) = job.output_assets
    (annotation,) = job.output_annotations
    assert annotation.payload["body"]["segments"] == [
        {"value": 1, "label": "foreground", "voxels": 6}
    ]
    assert isinstance(asset.source, bytes)
    mask = read_labelmap(asset.source, target.geometry)
    assert mask.voxels.count(1) == 6
    assert lines == [
        {"level": "info", "message": "series 1 of 1: 6 voxels above 300", "progress": 1.0}
    ]
    assert gzip.decompress(asset.source)[:4] == (348).to_bytes(4, "little")
