"""Labelmap files (volume-v1 §6) and the §4 reading of their affine."""

from __future__ import annotations

import gzip
import math
import struct
import sys

import pytest

from yggdrasil_processor.labelmap import Geometry, LabelmapError, read_labelmap, write_labelmap


def rotated(degrees: float, left_handed: bool = False) -> Geometry:
    a = math.radians(degrees)
    third = (0.0, 0.0, -1.0 if left_handed else 1.0)
    return Geometry(
        (5, 4, 3),
        (0.7, 0.9, 2.5),
        (-12.5, 30.0, 4.25),
        ((math.cos(a), math.sin(a), 0.0), (-math.sin(a), math.cos(a), 0.0), third),
    )


AXIAL = Geometry((5, 4, 3), (1.0, 1.0, 2.0), (0.0, 0.0, 0.0), ((1, 0, 0), (0, 1, 0), (0, 0, 1)))


@pytest.mark.parametrize(
    "geometry",
    [AXIAL, rotated(30), rotated(170), rotated(-60, left_handed=True)],
    ids=["axial", "oblique", "near-180", "left-handed"],
)
def test_round_trip_and_header(geometry: Geometry) -> None:
    voxels = bytes((n * 7) % 5 for n in range(geometry.voxels))
    data = write_labelmap(geometry, voxels)
    raw = gzip.decompress(data)
    assert struct.unpack_from("<i", raw, 0)[0] == 348
    assert struct.unpack_from("<8h", raw, 40) == (3, 5, 4, 3, 1, 1, 1, 1)
    assert struct.unpack_from("<hh", raw, 70) == (2, 8)
    assert struct.unpack_from("<3f", raw, 108) == (352.0, 1.0, 0.0)
    assert raw[123] == 2
    assert struct.unpack_from("<hh", raw, 252) == (1, 1)
    assert raw[148:228] == bytes(80) and raw[228:252] == bytes(24) and raw[328:344] == bytes(16)
    assert raw[344:348] == b"n+1\x00"
    assert len(raw) == 352 + geometry.voxels
    read = read_labelmap(data, geometry)
    assert read.voxels == voxels
    assert read.values() == {1, 2, 3, 4}
    # The sform and the qform alone give the same geometry.
    assert read_labelmap(data).geometry.same_as(geometry)
    qform_only = bytearray(raw)
    struct.pack_into("<h", qform_only, 254, 0)
    assert read_labelmap(bytes(qform_only)).geometry.same_as(geometry)


def test_uint16_and_big_endian() -> None:
    values = [0, 1, 300, 65535] * 15
    voxels = struct.pack(f"<{len(values)}H", *values)
    data = write_labelmap(AXIAL, voxels, "uint16")
    read = read_labelmap(data, AXIAL)
    assert (read.datatype, read.voxels, read.values()) == ("uint16", voxels, {1, 300, 65535})
    raw = bytearray(gzip.decompress(data))
    swapped = bytearray(raw)
    # Rewrite the header fields read here, and the voxels, big-endian.
    for offset, fmt in [(0, "i"), (40, "8h"), (70, "hh"), (76, "8f"), (108, "3f"), (252, "hh")]:
        struct.pack_into(f">{fmt}", swapped, offset, *struct.unpack_from(f"<{fmt}", raw, offset))
    for row in range(3):
        at = 280 + 16 * row
        struct.pack_into(">4f", swapped, at, *struct.unpack_from("<4f", raw, at))
    struct.pack_into(f">{len(values)}H", swapped, 352, *values)
    assert read_labelmap(bytes(swapped), AXIAL).voxels == voxels


@pytest.mark.parametrize("numpy", [True, False])
def test_counts(numpy: bool, monkeypatch: pytest.MonkeyPatch) -> None:
    """Voxels per non-zero value, with numpy or without it (it is an optional extra)."""
    if not numpy:
        monkeypatch.setitem(sys.modules, "numpy", None)
    values = [0, 1, 300, 65535, 1] * 12
    wide = read_labelmap(
        write_labelmap(AXIAL, struct.pack(f"<{len(values)}H", *values), "uint16"), AXIAL
    )
    assert wide.counts() == {1: 24, 300: 12, 65535: 12}
    narrow = read_labelmap(write_labelmap(AXIAL, bytes([0, 2, 2, 7] * 15)), AXIAL)
    assert narrow.counts() == {2: 30, 7: 15}
    assert read_labelmap(write_labelmap(AXIAL, bytes(60)), AXIAL).counts() == {}


def test_readers_refuse_files_off_the_geometry() -> None:
    data = write_labelmap(AXIAL, bytes(AXIAL.voxels))
    moved = Geometry(AXIAL.dimensions, AXIAL.spacing, (0.1, 0.0, 0.0), AXIAL.direction)
    with pytest.raises(LabelmapError) as error:
        read_labelmap(data, moved)
    assert error.value.code == "geometry"
    nearly = Geometry(AXIAL.dimensions, AXIAL.spacing, (0.005, 0.0, 0.0), AXIAL.direction)
    assert read_labelmap(data, nearly).geometry == nearly
    other = Geometry((5, 4, 4), AXIAL.spacing, AXIAL.origin, AXIAL.direction)
    with pytest.raises(LabelmapError):
        read_labelmap(data, other)


def test_refusals() -> None:
    with pytest.raises(ValueError, match="fill"):
        write_labelmap(AXIAL, bytes(10))
    with pytest.raises(LabelmapError) as error:
        read_labelmap(b"not a nifti file at all" * 20)
    assert error.value.code == "format"
    raw = bytearray(gzip.decompress(write_labelmap(AXIAL, bytes(AXIAL.voxels))))
    struct.pack_into("<hh", raw, 70, 256, 8)  # int8
    with pytest.raises(LabelmapError) as error:
        read_labelmap(bytes(raw))
    assert error.value.code == "datatype"
    struct.pack_into("<hh", raw, 70, 2, 8)
    struct.pack_into("<f", raw, 112, 2.0)
    with pytest.raises(LabelmapError) as error:
        read_labelmap(bytes(raw))
    assert error.value.code == "datatype"


def test_pixel_grid_masks() -> None:
    """A 2D mask (§6, 2D targets) round-trips on the image's pixel grid; other grids refuse it."""
    grid = Geometry.pixel(7, 5)
    voxels = bytearray(grid.voxels)
    voxels[3 + 7 * 2] = 1  # pixel [3, 2]
    data = write_labelmap(grid, bytes(voxels))
    raw = gzip.decompress(data)
    assert struct.unpack_from("<4h", raw, 40) == (3, 7, 5, 1)
    assert struct.unpack_from("<4f", raw, 280) == (-1.0, 0.0, 0.0, 0.0)
    assert struct.unpack_from("<4f", raw, 296) == (0.0, -1.0, 0.0, 0.0)
    assert read_labelmap(data, grid).voxels == bytes(voxels)
    assert read_labelmap(data).geometry.same_as(grid)
    for other in (Geometry.pixel(5, 7), Geometry.pixel(7, 6)):
        with pytest.raises(LabelmapError) as error:
            read_labelmap(data, other)
        assert error.value.code == "geometry"
    with pytest.raises(ValueError):
        Geometry.pixel(0, 5)


def test_geometry_json() -> None:
    document = AXIAL.to_json()
    assert Geometry.from_json(document) == Geometry.from_json({**document, "spacing": [1, 1, 2]})
    with pytest.raises(ValueError):
        Geometry.from_json({**document, "dimensions": [0, 1, 1]})
    affine = rotated(30).ras_affine()
    assert affine[3] == [0.0, 0.0, 0.0, 1.0]
    assert affine[0][3] == 12.5 and affine[1][3] == -30.0


def test_nibabel_reads_what_the_sdk_writes() -> None:
    nibabel = pytest.importorskip("nibabel")
    numpy = pytest.importorskip("numpy")
    geometry = rotated(-60, left_handed=True)
    voxels = bytes(n % 3 for n in range(geometry.voxels))
    image = nibabel.Nifti1Image.from_bytes(gzip.decompress(write_labelmap(geometry, voxels)))
    expected = numpy.array(geometry.ras_affine())
    assert numpy.allclose(image.get_sform(), expected, atol=1e-5)
    assert numpy.allclose(image.get_qform(), expected, atol=1e-5)
    data = numpy.asarray(image.dataobj)
    assert data.shape == geometry.dimensions
    assert data.tobytes(order="F") == voxels
