"""Series of several volumes (volume-v1.md §7): echoes and cardiac phases of a DICOM series,
a 4D NIfTI file and a 4D NRRD file."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

np: Any = pytest.importorskip("numpy")
nib: Any = pytest.importorskip("nibabel")
pytest.importorskip("pydicom")

from test_volume_vectors import DICOM, make_series, single_frame  # noqa: E402

from yggdrasil_processor.job import Asset  # noqa: E402
from yggdrasil_processor.volumes import (  # noqa: E402
    VolumeError,
    file_geometry,
    load_series,
    series_volumes,
)


def echo(vector: dict[str, Any], tmp_path: Path, number: int) -> list[Asset]:
    """The vector's series as echo ``number``: stored pixels plus 100 per echo after the first."""
    folder = tmp_path / f"echo-{number}"
    folder.mkdir()
    assets = single_frame(vector, folder)
    for asset in assets:
        pydicom = pytest.importorskip("pydicom")
        ds = pydicom.dcmread(asset.path)
        pixels = ds.pixel_array + 100 * (number - 1)
        ds.PixelData = pixels.astype(np.uint16).tobytes()
        ds.EchoNumbers = number
        ds.save_as(asset.path)
        asset.id = f"{asset.id}-e{number}"
        asset.meta = {"kind": "asset", "format": "dicom", "dicom": {"echoNumber": number}}
    return assets


def test_dual_echo_dicom(tmp_path: Path) -> None:
    vector = DICOM[0]
    series = make_series(
        vector["geometry"], [*echo(vector, tmp_path, 2), *echo(vector, tmp_path, 1)]
    )
    series.meta["volumes"] = [{"echoNumber": 1}, {"echoNumber": 2}]
    assert series_volumes(series) == [{"echoNumber": 1}, {"echoNumber": 2}]
    first = load_series(series)
    second = load_series(series, volume=1)
    assert first.geometry.same_as(second.geometry)
    slope = vector["rescale"]["slope"]
    assert np.allclose(second.data - first.data, 100 * slope)
    assert np.array_equal(load_series(series, volume=0).data, first.data)
    with pytest.raises(VolumeError, match="no volume 2"):
        load_series(series, volume=2)
    # Without the keys, the series holds twice the slices of its geometry.
    del series.meta["volumes"]
    with pytest.raises(VolumeError, match="more slices"):
        load_series(series)


def test_4d_nifti(tmp_path: Path) -> None:
    data = np.arange(4 * 3 * 2 * 3, dtype=np.int16).reshape((4, 3, 2, 3), order="F")
    affine = np.diag([2.0, 3.0, 4.0, 1.0])
    affine[:3, 3] = [-3.0, 3.0, 1.0]
    image = nib.Nifti1Image(data, affine)
    image.set_sform(affine, code=1)
    image.header.set_xyzt_units("mm")
    path = tmp_path / "four.nii.gz"
    nib.save(image, str(path))
    asset = Asset("n", "s", path, {"kind": "asset", "format": "nifti"})
    geometry = file_geometry(asset)
    assert geometry.dimensions == (4, 3, 2)
    series = make_series(None, [asset])
    series.meta["geometry"] = geometry.to_json()
    series.meta["volumes"] = [{"index": t} for t in range(3)]
    for t in range(3):
        volume = load_series(series, volume=t)
        assert volume.geometry.same_as(geometry)
        assert np.array_equal(volume.data, data[..., t])
    with pytest.raises(VolumeError, match="no volume 3"):
        load_series(series, volume=3)
    # A 4D file uploaded before volume keys were recorded (no geometry, no keys): its first volume.
    assert np.array_equal(load_series(make_series(None, [asset])).data, data[..., 0])


def phase(vector: dict[str, Any], tmp_path: Path, trigger: float) -> list[Asset]:
    """The vector's series as the cardiac phase at ``trigger`` ms (no Temporal Position
    Identifier): stored pixels plus the trigger time."""
    folder = tmp_path / f"phase-{trigger}"
    folder.mkdir()
    assets = single_frame(vector, folder)
    pydicom = pytest.importorskip("pydicom")
    for asset in assets:
        ds = pydicom.dcmread(asset.path)
        ds.PixelData = (ds.pixel_array + int(trigger)).astype(np.uint16).tobytes()
        ds.TriggerTime = trigger
        ds.save_as(asset.path)
        asset.id = f"{asset.id}-t{trigger}"
        asset.meta = {"kind": "asset", "format": "dicom", "dicom": {"triggerTime": trigger}}
    return assets


def test_cine_by_trigger_time(tmp_path: Path) -> None:
    vector = DICOM[0]
    series = make_series(
        vector["geometry"], [*phase(vector, tmp_path, 40.5), *phase(vector, tmp_path, 0.0)]
    )
    series.meta["volumes"] = [{"triggerTime": 0.0}, {"triggerTime": 40.5}]
    first = load_series(series)
    second = load_series(series, volume=1)
    assert np.allclose(second.data - first.data, 40 * vector["rescale"]["slope"])


def nrrd_file(path: Path, sizes: list[int], directions: str, data: Any, encoding: str) -> Path:
    payload = data.astype("<i2").tobytes(order="F")
    if encoding == "gzip":
        import gzip

        payload = gzip.compress(payload)
    header = (
        "NRRD0004\ntype: short\n"
        f"dimension: {len(sizes)}\nspace: left-posterior-superior\n"
        f"sizes: {' '.join(map(str, sizes))}\nspace directions: {directions}\n"
        f"endian: little\nencoding: {encoding}\nspace origin: (1,2,3)\n\n"
    )
    path.write_bytes(header.encode() + payload)
    return path


@pytest.mark.parametrize("encoding", ["raw", "gzip"])
def test_4d_nrrd(tmp_path: Path, encoding: str) -> None:
    spatial = (4, 3, 2)
    volumes = np.arange(3 * 4 * 3 * 2, dtype=np.int16).reshape((3, *spatial))
    axes = "(2,0,0) (0,3,0) (0,0,4)"
    files = {
        # Time last: the volumes one after another.
        "last": nrrd_file(
            tmp_path / f"last-{encoding}.nrrd",
            [*spatial, 3],
            f"{axes} none",
            np.stack(list(volumes), axis=-1),
            encoding,
        ),
        # A list first: the volumes interleaved, voxel by voxel.
        "first": nrrd_file(
            tmp_path / f"first-{encoding}.nrrd",
            [3, *spatial],
            f"none {axes}",
            np.stack(list(volumes), axis=0),
            encoding,
        ),
    }
    for name, path in files.items():
        asset = Asset(name, "s", path, {"kind": "asset", "format": "nrrd"})
        geometry = file_geometry(asset)
        assert geometry.dimensions == spatial
        assert geometry.origin == (1.0, 2.0, 3.0)
        series = make_series(None, [asset])
        series.meta["geometry"] = geometry.to_json()
        series.meta["volumes"] = [{"index": t} for t in range(3)]
        for t in range(3):
            assert np.array_equal(load_series(series, volume=t).data, volumes[t]), (name, t)
        with pytest.raises(VolumeError, match="no volume 3"):
            load_series(series, volume=3)


def test_nrrd_spatial_axis_in_the_middle(tmp_path: Path) -> None:
    path = nrrd_file(
        tmp_path / "middle.nrrd",
        [4, 3, 3, 2],
        "(2,0,0) none (0,3,0) (0,0,4)",
        np.zeros((4, 3, 3, 2), dtype=np.int16),
        "raw",
    )
    with pytest.raises(VolumeError, match="first or last axis"):
        file_geometry(Asset("m", "s", path, {"kind": "asset", "format": "nrrd"}))
