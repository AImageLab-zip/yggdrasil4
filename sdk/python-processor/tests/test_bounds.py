"""Regression tests for the internal review's finding L4: the SDK's readers inflate and
read no more than the file (or the series' geometry) declares, and refuse non-finite header
values. Peaks are measured with ``tracemalloc``, which sees bytes objects and numpy arrays."""

from __future__ import annotations

import gzip
import struct
import tracemalloc
from collections.abc import Callable
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest

from yggdrasil_processor.labelmap import Geometry, LabelmapError, read_labelmap, write_labelmap

GEOMETRY = Geometry((4, 3, 2), (1.0, 1.0, 2.0), (0.0, 0.0, 0.0), ((1, 0, 0), (0, 1, 0), (0, 0, 1)))
BOMB = 128 * 1024 * 1024
BOUND = 16 * 1024 * 1024


def peak(run: Callable[[], object]) -> tuple[int, BaseException | None]:
    """The peak of traced allocations while ``run`` runs, and what it raised."""
    tracemalloc.start()
    error: BaseException | None = None
    try:
        run()
    except Exception as caught:
        error = caught
    finally:
        _, top = tracemalloc.get_traced_memory()
        tracemalloc.stop()
    return top, error


def mask_nifti() -> bytes:
    return gzip.decompress(write_labelmap(GEOMETRY, bytes(GEOMETRY.voxels)))


def bombed(head: bytes) -> bytes:
    """``head`` followed by BOMB zero bytes, gzipped (about 128 KiB)."""
    stream = gzip.compress(head + bytes(BOMB), compresslevel=9, mtime=0)
    return stream


@pytest.fixture(scope="module")
def mask_bomb() -> bytes:
    return bombed(mask_nifti())


def test_read_labelmap_bounds_inflation_by_the_target(mask_bomb: bytes) -> None:
    top, error = peak(lambda: read_labelmap(mask_bomb, GEOMETRY))
    assert isinstance(error, LabelmapError)
    assert top < BOUND


def test_read_labelmap_bounds_inflation_by_its_header(mask_bomb: bytes) -> None:
    top, error = peak(lambda: read_labelmap(mask_bomb))
    assert isinstance(error, LabelmapError)
    assert top < BOUND


def test_read_labelmap_reads_a_mask_with_a_few_trailing_bytes() -> None:
    data = gzip.compress(mask_nifti() + b"\0" * 16)
    assert read_labelmap(data, GEOMETRY).voxels == bytes(GEOMETRY.voxels)


@pytest.mark.parametrize(
    ("offset", "value"),
    [
        (80, float("nan")),  # pixdim[1]
        (84, float("inf")),  # pixdim[2]
        (108, float("nan")),  # vox_offset
        (112, float("inf")),  # scl_slope
        (256, float("nan")),  # quatern_b
        (268, float("-inf")),  # qoffset_x
        (280, float("inf")),  # srow_x[0]
        (324, float("nan")),  # srow_z[3]
    ],
)
def test_read_labelmap_rejects_non_finite_header_values(offset: int, value: float) -> None:
    raw = bytearray(mask_nifti())
    struct.pack_into("<f", raw, offset, value)
    with pytest.raises(LabelmapError):
        read_labelmap(bytes(raw))


# --- Volumes -----------------------------------------------------------------------------------

np: Any = pytest.importorskip("numpy")
nib: Any = pytest.importorskip("nibabel")
pydicom: Any = pytest.importorskip("pydicom")

from yggdrasil_processor.job import Asset, Entity  # noqa: E402
from yggdrasil_processor.volumes import VolumeError, load_series  # noqa: E402

GEOMETRY_META = {
    "dimensions": [4, 3, 2],
    "spacing": [1.0, 1.0, 2.0],
    "origin": [0.0, 0.0, 0.0],
    "direction": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
}


def series(path: Path, fmt: str) -> Entity:
    entity = Entity("series", "s", "st", {"kind": "series", "geometry": GEOMETRY_META})
    entity.assets.append(Asset("a", "s", path, {"kind": "asset", "format": fmt}))
    return entity


def nifti_header(shape: tuple[int, int, int]) -> bytes:
    """A NIfTI-1 header of uint8 voxels of ``shape`` on the identity affine (RAS)."""
    image = nib.Nifti1Image(np.zeros((1, 1, 1), np.uint8), np.diag([-1.0, -1.0, 2.0, 1.0]))
    image.header.set_data_shape(shape)
    return bytes(image.header.binaryblock) + b"\0" * 4


def test_volumes_check_the_shape_before_reading_voxels(tmp_path: Path) -> None:
    path = tmp_path / "big.nii.gz"
    path.write_bytes(bombed(nifti_header((512, 512, 512))))
    top, error = peak(lambda: load_series(series(path, "nifti")))
    assert isinstance(error, VolumeError)
    assert top < BOUND


def test_volumes_read_no_more_than_the_declared_voxels(tmp_path: Path) -> None:
    path = tmp_path / "trailing.nii.gz"
    path.write_bytes(bombed(nifti_header((4, 3, 2)) + bytes(24)))
    top, error = peak(lambda: load_series(series(path, "nifti")))
    assert top < BOUND, error


def dicom_bytes(rows: int, columns: int, pixel_data: bytes, syntax: str) -> bytes:
    meta = pydicom.dataset.FileMetaDataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
    meta.MediaStorageSOPInstanceUID = pydicom.uid.generate_uid()
    meta.TransferSyntaxUID = syntax
    ds = pydicom.dataset.FileDataset("x", {}, file_meta=meta, preamble=b"\0" * 128)
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.Modality = "CT"
    ds.Rows, ds.Columns = rows, columns
    ds.PixelSpacing = [1.0, 1.0]
    ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
    ds.ImagePositionPatient = [0, 0, 0]
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit = 15
    ds.PixelRepresentation = 0
    ds.PixelData = pixel_data
    if syntax != pydicom.uid.ExplicitVRLittleEndian:
        ds["PixelData"].VR = "OB"
        ds["PixelData"].is_undefined_length = True
    out = BytesIO()
    ds.save_as(out, enforce_file_format=True)
    return out.getvalue()


def test_volumes_refuse_a_dicom_element_whose_length_lies(tmp_path: Path) -> None:
    data = bytearray(dicom_bytes(3, 4, bytes(24), pydicom.uid.ExplicitVRLittleEndian))
    # A private OB element at the end that claims almost 2 GiB.
    data += struct.pack("<HH2sHI", 0x0009, 0x1010, b"OB", 0, 0x7FFFFFF0) + bytes(16)
    path = tmp_path / "lying.dcm"
    path.write_bytes(bytes(data))
    top, error = peak(lambda: load_series(series(path, "dicom")))
    assert error is not None
    assert top < BOUND


def test_volumes_refuse_frames_larger_than_the_geometry(tmp_path: Path) -> None:
    # RLE Lossless, which pydicom decodes itself: 30000 by 30000 declared, a short frame.
    frame = struct.pack("<16I", 2, 64, 72, *([0] * 13)) + b"\x00\x00" * 8
    pixel_data = pydicom.encaps.encapsulate([frame])
    path = tmp_path / "huge.dcm"
    path.write_bytes(dicom_bytes(30000, 30000, pixel_data, pydicom.uid.RLELossless))
    top, error = peak(lambda: load_series(series(path, "dicom")))
    assert isinstance(error, VolumeError), error
    assert top < BOUND


def nrrd_file(sizes: tuple[int, int, int], data: bytes, encoding: str = "gzip") -> bytes:
    """An attached NRRD of uchar voxels of ``sizes`` on GEOMETRY_META's axes (RAS)."""
    header = (
        "NRRD0004\ntype: uchar\ndimension: 3\nspace: right-anterior-superior\n"
        f"sizes: {' '.join(map(str, sizes))}\n"
        "space directions: (-1,0,0) (0,-1,0) (0,0,2)\n"
        f"endian: little\nencoding: {encoding}\nspace origin: (0,0,0)\n\n"
    )
    return header.encode() + data


def bare_series(path: Path, fmt: str) -> Entity:
    """A series without a geometry in its metadata (the file's fallback)."""
    entity = Entity("series", "s", "st", {"kind": "series"})
    entity.assets.append(Asset("a", "s", path, {"kind": "asset", "format": fmt}))
    return entity


def test_nrrd_gzip_inflates_no_more_than_declared(tmp_path: Path) -> None:
    path = tmp_path / "bomb.nrrd"
    path.write_bytes(nrrd_file((4, 3, 2), gzip.compress(bytes(24 + BOMB), mtime=0)))
    for entity in (series(path, "nrrd"), bare_series(path, "nrrd")):

        def run(entity: Entity = entity) -> object:
            return load_series(entity)

        top, error = peak(run)
        assert isinstance(error, VolumeError), error
        assert "inflates past" in str(error)
        assert top < BOUND


def test_nrrd_header_checked_against_the_geometry_before_inflating(tmp_path: Path) -> None:
    path = tmp_path / "big.nrrd"
    path.write_bytes(nrrd_file((512, 512, 512), gzip.compress(bytes(BOMB), mtime=0)))
    top, error = peak(lambda: load_series(series(path, "nrrd")))
    assert isinstance(error, VolumeError), error
    assert top < BOUND


def test_dicom_without_geometry_bounds_its_frames(tmp_path: Path) -> None:
    frame = struct.pack("<16I", 2, 64, 72, *([0] * 13)) + b"\x00\x00" * 8
    pixel_data = pydicom.encaps.encapsulate([frame])
    path = tmp_path / "huge.dcm"
    path.write_bytes(dicom_bytes(30000, 30000, pixel_data, pydicom.uid.RLELossless))
    top, error = peak(lambda: load_series(bare_series(path, "dicom")))
    assert isinstance(error, VolumeError), error
    assert top < BOUND


def test_nrrd_hex_data_is_read(tmp_path: Path) -> None:
    # Uploads de-identified before NRRD hex data was rewritten kept it.
    values = bytes(range(24))
    path = tmp_path / "hex.nrrd"
    path.write_bytes(nrrd_file((4, 3, 2), values.hex().encode() + b"\n", "hex"))
    volume = load_series(bare_series(path, "nrrd"))
    assert bytes(volume.data.astype("uint8").ravel(order="F")) == values
    path.write_bytes(nrrd_file((4, 3, 2), b"zz" * 24, "hex"))
    with pytest.raises(VolumeError):
        load_series(bare_series(path, "nrrd"))
