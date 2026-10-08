"""The shared volume geometry vectors (specs/geometry/vectors/volume-v1.json), which the web app's
`packages/cornerstone/tests/vectors.test.ts` reads too: NIfTI and NRRD files, and a DICOM series
as single-frame instances and as one Enhanced CT, load on the same canonical geometry."""

from __future__ import annotations

import base64
import json
import threading
from pathlib import Path
from typing import Any

import pytest

np: Any = pytest.importorskip("numpy")
pytest.importorskip("nibabel")
pydicom: Any = pytest.importorskip("pydicom")

from yggdrasil_processor.job import Asset, Entity, Job  # noqa: E402
from yggdrasil_processor.labelmap import Geometry, read_labelmap  # noqa: E402
from yggdrasil_processor.volumes import (  # noqa: E402
    VolumeError,
    dicom_geometry,
    file_geometry,
    labelmap_bytes,
    load_series,
)

VECTORS: dict[str, Any] = json.loads(
    (
        Path(__file__).resolve().parents[3] / "specs" / "geometry" / "vectors" / "volume-v1.json"
    ).read_text("utf-8")
)
FILES: list[dict[str, Any]] = VECTORS["files"]
DICOM: list[dict[str, Any]] = VECTORS["dicom"]


def expected_voxels(vector: dict[str, Any]) -> Any:
    i, j, k = np.indices(vector["geometry"]["dimensions"])
    voxels = vector["voxels"]
    steps = voxels["steps"]
    return voxels["base"] + i * steps[0] + j * steps[1] + k * steps[2]


def assert_geometry(actual: Geometry, expected: dict[str, Any]) -> None:
    assert list(actual.dimensions) == expected["dimensions"]
    assert np.allclose(actual.spacing, expected["spacing"], atol=1e-5)
    assert np.allclose(actual.origin, expected["origin"], atol=1e-4)
    assert np.allclose(actual.direction, expected["direction"], atol=1e-5)
    assert actual.same_as(Geometry.from_json(expected))


def make_series(meta_geometry: dict[str, Any] | None, assets: list[Asset]) -> Entity:
    meta: dict[str, Any] = {"kind": "series"}
    if meta_geometry is not None:
        meta["geometry"] = meta_geometry
    entity = Entity("series", "s", "st", meta)
    entity.assets.extend(assets)
    return entity


def job_logging_to(lines: list[dict[str, Any]], tmp_path: Path) -> Job:
    return Job(
        id="j",
        project="p",
        targets=[],
        parameters={},
        parameters_hash="",
        outputs={},
        descriptor={},
        manifest={},
        entities={},
        assets={},
        annotations=[],
        work_dir=tmp_path,
        cancelled=threading.Event(),
        logger=lines.append,
    )


def file_asset(vector: dict[str, Any], tmp_path: Path) -> Asset:
    data = base64.b64decode(vector["file"])
    gzipped = data[:2] == b"\x1f\x8b"
    suffix = ".nrrd" if vector["format"] == "nrrd" else ".nii.gz" if gzipped else ".nii"
    path = tmp_path / f"{vector['name']}{suffix}"
    path.write_bytes(data)
    return Asset("a", "s", path, {"kind": "asset", "format": vector["format"]})


@pytest.mark.parametrize("vector", FILES, ids=[v["name"] for v in FILES])
def test_file_vectors(vector: dict[str, Any], tmp_path: Path) -> None:
    asset = file_asset(vector, tmp_path)
    assert_geometry(file_geometry(asset), vector["geometry"])

    # On the series' geometry from its metadata, as the web app writes it.
    volume = load_series(make_series(vector["geometry"], [asset]))
    assert_geometry(volume.geometry, vector["geometry"])
    assert np.array_equal(volume.data, expected_voxels(vector))

    # Without one: the file's own geometry, said in the job log.
    lines: list[dict[str, Any]] = []
    fallback = load_series(make_series(None, [asset]), job_logging_to(lines, tmp_path))
    assert_geometry(fallback.geometry, vector["geometry"])
    assert np.array_equal(fallback.data, expected_voxels(vector))
    assert lines == [
        {
            "level": "warning",
            "message": "series s has no volume geometry in its metadata: using the geometry "
            f"its {'NRRD' if vector['format'] == 'nrrd' else 'NIfTI'} file declares",
        }
    ]

    # A mask written on it reads back on the vector's geometry.
    mask = (volume.data > volume.data.mean()).astype(np.uint8)
    assert read_labelmap(labelmap_bytes(volume.geometry, mask), volume.geometry).values() == {1}

    # Off the series' geometry: refused.
    moved = dict(vector["geometry"])
    moved["origin"] = [moved["origin"][0] + 1, *moved["origin"][1:]]
    with pytest.raises(VolumeError, match="geometry"):
        load_series(make_series(moved, [asset]))


def write_dataset(ds: Any, path: Path) -> None:
    ds.save_as(str(path), enforce_file_format=True)


def base_dataset(sop_class: str, rows: int, columns: int) -> Any:
    meta = pydicom.dataset.FileMetaDataset()
    meta.MediaStorageSOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = pydicom.uid.generate_uid()
    meta.TransferSyntaxUID = pydicom.uid.ExplicitVRLittleEndian
    ds = pydicom.dataset.FileDataset("x", {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = sop_class
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.Modality = "CT"
    ds.Rows, ds.Columns = rows, columns
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    return ds


def stored_slices(vector: dict[str, Any]) -> list[Any]:
    """Each listed slice's stored pixels, ``[row, column]``."""
    values = expected_voxels(vector)
    offset = -vector["rescale"]["intercept"]
    return [(values[:, :, s["k"]].T + offset).astype(np.uint16) for s in vector["slices"]]


def single_frame(vector: dict[str, Any], tmp_path: Path) -> list[Asset]:
    assets = []
    for n, (placed, pixels) in enumerate(zip(vector["slices"], stored_slices(vector), strict=True)):
        ds = base_dataset("1.2.840.10008.5.1.4.1.1.2", vector["rows"], vector["columns"])
        ds.ImagePositionPatient = placed["imagePositionPatient"]
        ds.ImageOrientationPatient = vector["imageOrientationPatient"]
        ds.PixelSpacing = vector["pixelSpacing"]
        ds.SliceThickness = 3.0
        ds.RescaleSlope = vector["rescale"]["slope"]
        ds.RescaleIntercept = vector["rescale"]["intercept"]
        ds.PixelData = pixels.tobytes()
        path = tmp_path / f"slice-{n}.dcm"
        write_dataset(ds, path)
        assets.append(Asset(f"a{n}", "s", path, {"kind": "asset", "format": "dicom"}))
    return assets


def enhanced_ct(vector: dict[str, Any], path: Path, per_frame: bool = True) -> Asset:
    """The series as one Enhanced CT Image: frames in the listed order, each placed by its Plane
    Position Sequence; orientation, pixel measures and rescaling in the shared groups."""
    Dataset, Sequence = pydicom.dataset.Dataset, pydicom.sequence.Sequence
    ds = base_dataset("1.2.840.10008.5.1.4.1.1.2.1", vector["rows"], vector["columns"])
    slices = stored_slices(vector)
    ds.NumberOfFrames = len(slices)
    orientation, measures, transformation, shared = Dataset(), Dataset(), Dataset(), Dataset()
    orientation.ImageOrientationPatient = vector["imageOrientationPatient"]
    measures.PixelSpacing = vector["pixelSpacing"]
    measures.SliceThickness = 2.5
    transformation.RescaleSlope = vector["rescale"]["slope"]
    transformation.RescaleIntercept = vector["rescale"]["intercept"]
    transformation.RescaleType = "HU"
    shared.PlaneOrientationSequence = Sequence([orientation])
    shared.PixelMeasuresSequence = Sequence([measures])
    shared.PixelValueTransformationSequence = Sequence([transformation])
    ds.SharedFunctionalGroupsSequence = Sequence([shared])
    if per_frame:
        groups = []
        for placed in vector["slices"]:
            position, group = Dataset(), Dataset()
            position.ImagePositionPatient = placed["imagePositionPatient"]
            group.PlanePositionSequence = Sequence([position])
            groups.append(group)
        ds.PerFrameFunctionalGroupsSequence = Sequence(groups)
    ds.PixelData = b"".join(s.tobytes() for s in slices)
    write_dataset(ds, path)
    return Asset("mf", "s", path, {"kind": "asset", "format": "dicom"})


@pytest.mark.parametrize("vector", DICOM, ids=[v["name"] for v in DICOM])
def test_dicom_vectors(vector: dict[str, Any], tmp_path: Path) -> None:
    rows, columns = vector["rows"], vector["columns"]
    spacing = vector["pixelSpacing"]
    found, order = dicom_geometry(
        [
            (s["imagePositionPatient"], vector["imageOrientationPatient"], spacing)
            for s in vector["slices"]
        ],
        rows,
        columns,
    )
    assert_geometry(found, vector["geometry"])
    assert [vector["slices"][m]["k"] for m in order] == list(range(len(order)))
    expected = expected_voxels(vector)

    single = load_series(make_series(vector["geometry"], single_frame(vector, tmp_path)))
    assert np.array_equal(single.data, expected)

    enhanced = enhanced_ct(vector, tmp_path / "enhanced.dcm")
    on_meta = load_series(make_series(vector["geometry"], [enhanced]))
    assert np.array_equal(on_meta.data, expected)

    lines: list[dict[str, Any]] = []
    fallback = load_series(make_series(None, [enhanced]), job_logging_to(lines, tmp_path))
    assert_geometry(fallback.geometry, vector["geometry"])
    assert np.array_equal(fallback.data, expected)
    assert [line["level"] for line in lines] == ["warning"]
    assert "its DICOM instances" in lines[0]["message"]

    moved = dict(vector["geometry"])
    moved["origin"] = [moved["origin"][0] + 1, *moved["origin"][1:]]
    with pytest.raises(VolumeError, match="another geometry"):
        load_series(make_series(moved, [enhanced]))

    bare = enhanced_ct(vector, tmp_path / "bare.dcm", per_frame=False)
    with pytest.raises(VolumeError, match="per-frame positions"):
        load_series(make_series(None, [bare]))


def test_irregular_dicom_is_not_a_volume() -> None:
    vector = DICOM[0]
    iop = vector["imageOrientationPatient"]
    spacing = vector["pixelSpacing"]
    positions = [s["imagePositionPatient"] for s in vector["slices"]]
    # Slice k = 0 twice: two volumes.
    with pytest.raises(VolumeError, match="same position"):
        dicom_geometry([(p, iop, spacing) for p in [*positions, positions[1]]], 3, 4)
    bent = [list(p) for p in positions]
    bent[0][0] += 1.0
    with pytest.raises(VolumeError, match=r"tilt|irregular"):
        dicom_geometry([(p, iop, spacing) for p in bent], 3, 4)


def test_one_slice_keeps_the_metadata_slice_spacing(tmp_path: Path) -> None:
    # The web app's geometry of a one-slice series has spacing 1 along the normal; the file's
    # Slice Thickness (§3.4) does not make it another geometry.
    vector = DICOM[0]
    first = next(s for s in vector["slices"] if s["k"] == 0)
    one = {**vector, "slices": [first]}
    (asset,) = single_frame(one, tmp_path)
    geometry = dict(vector["geometry"])
    geometry["dimensions"] = [vector["columns"], vector["rows"], 1]
    geometry["spacing"] = [*geometry["spacing"][:2], 1.0]
    volume = load_series(make_series(geometry, [asset]))
    assert volume.data.shape == (vector["columns"], vector["rows"], 1)
    assert np.array_equal(volume.data[:, :, 0], expected_voxels(vector)[:, :, 0])
