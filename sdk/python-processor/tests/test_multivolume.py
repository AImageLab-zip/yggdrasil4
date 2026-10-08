"""Series of several volumes (volume-v1.md §7): echoes of a DICOM series and a 4D NIfTI file."""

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
    # A 4D file uploaded before WP-67 (no geometry, no keys): its first volume.
    assert np.array_equal(load_series(make_series(None, [asset])).data, data[..., 0])
