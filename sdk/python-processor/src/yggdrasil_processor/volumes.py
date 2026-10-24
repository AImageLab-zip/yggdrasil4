"""Series as numpy arrays on their canonical geometry (specs/geometry/volume-v1.md).

Needs the ``volumes`` extra (``pip install 'yggdrasil-processor[volumes]'``): numpy, nibabel and
pydicom. :func:`load_series` reads a decrypted volume series into an ``[i, j, k]`` array: a NIfTI
or attached NRRD file (§4, §5, the file's index order), or DICOM (§3: single-frame instances, or
the frames of an enhanced multi-frame instance, sorted along the slice normal).
:func:`labelmap_bytes` writes a mask on that geometry as a labelmap asset (§6); :func:`to_nifti`
and :func:`read_aligned` hand volumes to tools that read and write NIfTI files.

Every reader is bounded by a geometry before it reads voxels (review finding L4): the series'
geometry from its metadata, or, for a series that has none (uploaded before series
recorded their geometry, or a multi-frame DICOM series uploaded before that geometry was
recorded), the geometry its file declares, which
:func:`load_series` reports in the job log.
"""

from __future__ import annotations

import gzip
import math
import re
import zlib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import TYPE_CHECKING, Any

import nibabel
import numpy as np
import numpy.typing as npt

from .job import Asset, Entity
from .labelmap import EPS_DIR, Geometry, _quaternion_columns, eps_mm, write_labelmap

if TYPE_CHECKING:
    from .job import Job

nib: Any = nibabel
"""nibabel, whose calls are partly untyped."""

__all__ = [
    "Volume",
    "VolumeError",
    "aligned",
    "dicom_geometry",
    "file_geometry",
    "labelmap_bytes",
    "load_series",
    "nifti_bytes",
    "nifti_geometry",
    "read_aligned",
    "series_volumes",
    "to_nifti",
]

Vec3 = tuple[float, float, float]

_INFLATE_SLACK = 64 * 1024
"""Bytes a gzip stream may inflate past what its header declares (ignored); more fails (L4)."""
_MAX_BYTES = 2**31
"""The most voxel data a file may declare: 2 GiB, as the web app's readers."""
_MAX_FRAME_SIDE = 16384
"""The longest side of a DICOM frame read without a geometry from the metadata (the viewer's)."""


class VolumeError(ValueError):
    """The series is not a volume this module reads, or a file is not on its geometry."""


@dataclass(frozen=True)
class Volume:
    data: npt.NDArray[Any]
    """Voxel values indexed ``[i, j, k]``: rescaled values for DICOM, scaled values for NIfTI,
    stored values for NRRD."""
    geometry: Geometry


# --- Geometry (§2) ------------------------------------------------------------------------------


def _flip(v: Sequence[float]) -> Vec3:
    """RAS ↔ LPS (§4)."""
    return (-float(v[0]), -float(v[1]), float(v[2]))


def _identity(v: Sequence[float]) -> Vec3:
    return (float(v[0]), float(v[1]), float(v[2]))


def _orthonormal(direction: Sequence[Vec3]) -> bool:
    for a in range(3):
        for b in range(a, 3):
            dot = sum(direction[a][i] * direction[b][i] for i in range(3))
            if abs(dot - (1.0 if a == b else 0.0)) > EPS_DIR:
                return False
    return True


def _geometry(
    dimensions: Sequence[int],
    columns: Sequence[Sequence[float]],
    origin: Sequence[float],
    to_lps: Any,
) -> Geometry:
    """Spacing, direction and origin from the index axes' world vectors (§4.3)."""
    if not all(math.isfinite(float(v)) for c in [*columns, origin] for v in c):
        raise VolumeError("a geometry value is not finite")
    spacing = [math.sqrt(sum(float(v) ** 2 for v in c)) for c in columns]
    if not all(s > 0 for s in spacing):
        raise VolumeError("an axis has zero spacing")
    direction = [to_lps([float(v) / s for v in c]) for c, s in zip(columns, spacing, strict=True)]
    if not _orthonormal(direction):
        raise VolumeError("the axes are not orthogonal (§4.3)")
    return Geometry(
        (int(dimensions[0]), int(dimensions[1]), int(dimensions[2])),
        (spacing[0], spacing[1], spacing[2]),
        to_lps(origin),
        (direction[0], direction[1], direction[2]),
    )


def _volume_shape(shape: tuple[int, ...]) -> tuple[int, int, int]:
    """The three dimensions of a header's shape: 2D images get one slice, extra axes must be 1."""
    if len(shape) == 2:
        return (shape[0], shape[1], 1)
    if len(shape) < 2 or any(n != 1 for n in shape[3:]):
        raise VolumeError(f"a {len(shape)}D image is not one volume")
    return (shape[0], shape[1], shape[2])


def _three_d(data: npt.NDArray[Any]) -> npt.NDArray[Any]:
    if data.ndim == 2:
        return data[:, :, np.newaxis]
    if data.ndim > 3 and all(n == 1 for n in data.shape[3:]):
        return data.reshape(data.shape[:3])
    if data.ndim != 3:
        raise VolumeError(f"a {data.ndim}D image is not one volume")
    return data


# --- NIfTI (§4) ---------------------------------------------------------------------------------

_UNITS_TO_MM = {1: 1000.0, 2: 1.0, 3: 0.001}


def nifti_geometry(header: Any, dimensions: Sequence[int] | None = None) -> Geometry:
    """The canonical geometry of a nibabel NIfTI-1 or NIfTI-2 header (§4): the sform when its
    code is positive, else the qform, else pixdim alone, in millimetres. nibabel's own ``affine``
    differs for files without a transform (it centres them) and ignores ``xyzt_units``, so the
    affine is read from the fields, as the web app reads it."""

    def floats(name: str) -> list[float]:
        values = [float(v) for v in np.asarray(header[name]).reshape(-1)]
        if not all(math.isfinite(v) for v in values):
            raise VolumeError(f"the NIfTI header's {name} is not finite")
        return values

    def positive(value: float) -> float:
        return value if value > 0 else 1.0

    pixdim = floats("pixdim")
    columns: list[Vec3]
    if int(header["sform_code"]) > 0:
        rows = [floats(f"srow_{axis}") for axis in "xyz"]
        columns = [(rows[0][c], rows[1][c], rows[2][c]) for c in range(3)]
        offset: Vec3 = (rows[0][3], rows[1][3], rows[2][3])
    elif int(header["qform_code"]) > 0:
        b, c, d = (floats(f"quatern_{q}")[0] for q in "bcd")
        qfac = -1.0 if pixdim[0] < 0 else 1.0
        r0, r1, r2 = _quaternion_columns(b, c, d)
        scales = (positive(pixdim[1]), positive(pixdim[2]), positive(pixdim[3]) * qfac)
        columns = [
            (r[0] * s, r[1] * s, r[2] * s) for r, s in zip((r0, r1, r2), scales, strict=True)
        ]
        ox, oy, oz = (floats(f"qoffset_{q}")[0] for q in "xyz")
        offset = (ox, oy, oz)
    else:
        dx, dy, dz = (positive(p) for p in pixdim[1:4])
        columns = [(dx, 0.0, 0.0), (0.0, dy, 0.0), (0.0, 0.0, dz)]
        offset = (0.0, 0.0, 0.0)
    units = _UNITS_TO_MM.get(int(header["xyzt_units"]) & 0x07, 1.0)
    if dimensions is None:
        dimensions = _volume_shape(tuple(int(n) for n in header.get_data_shape()))
    return _geometry(
        dimensions,
        [tuple(v * units for v in c) for c in columns],
        tuple(v * units for v in offset),
        _flip,
    )


def _image_geometry(image: Any, dimensions: tuple[int, int, int]) -> Geometry:
    header = image.header
    if isinstance(header, nib.nifti1.Nifti1Header):  # NIfTI-2 headers are a subclass
        return nifti_geometry(header, dimensions)
    affine = np.asarray(image.affine, dtype=float)
    columns = [[float(v) for v in affine[:3, a]] for a in range(3)]
    return _geometry(dimensions, columns, [float(v) for v in affine[:3, 3]], _flip)


def aligned(image: Any, geometry: Geometry) -> npt.NDArray[Any]:
    """The voxels of a nibabel image that lies on ``geometry`` (within §6's tolerances), as
    tools that keep the input's space write them (TotalSegmentator, nnU-Net). The header's shape
    and affine are checked before any voxel is read, so a file declaring more voxels than the
    geometry is never inflated (review finding L4)."""
    shape = _volume_shape(tuple(int(n) for n in image.shape))
    if shape != geometry.dimensions:
        raise VolumeError("the image does not lie on the series' geometry")
    if not geometry.same_as(_image_geometry(image, shape)):
        raise VolumeError("the image does not lie on the series' geometry")
    return _three_d(np.asanyarray(image.dataobj))


def read_aligned(path: Path, geometry: Geometry) -> npt.NDArray[Any]:
    """:func:`aligned` for a NIfTI file."""
    try:
        return aligned(nib.load(str(path)), geometry)
    except VolumeError:
        raise VolumeError(f"{path.name} does not lie on the series' geometry") from None
    except Exception as error:  # nibabel raises many types on bad headers
        raise VolumeError(f"{path.name} is not a readable NIfTI file: {error}") from None


def _load(asset: Asset) -> Any:
    """A nibabel image of a NIfTI asset: from its file, or from the plaintext it holds in memory
    (the export worker's), inflated no further than its header declares (review finding L4)."""
    if asset.data is None:
        return nib.load(str(asset.path))
    raw = asset.data
    if raw[:2] == b"\x1f\x8b":
        inflate = zlib.decompressobj(wbits=31)
        head = inflate.decompress(raw, 544)
        if len(head) < 348:
            raise VolumeError(f"{asset.id} is not a NIfTI file")
        two = head[:4] in (b"\x1c\x02\x00\x00", b"\x00\x00\x02\x1c")
        klass = nib.Nifti2Header if two else nib.Nifti1Header
        header = klass.from_fileobj(BytesIO(head))
        shape = tuple(int(n) for n in header.get_data_shape())
        size = math.prod(shape) * np.dtype(header.get_data_dtype()).itemsize
        if size > _MAX_BYTES:
            raise VolumeError(f"{asset.id} declares more than 2 GiB of voxels")
        limit = int(header.get_data_offset()) + size + _INFLATE_SLACK
        raw = head + inflate.decompress(inflate.unconsumed_tail, max(limit - len(head), 1))
    two = raw[:4] in (b"\x1c\x02\x00\x00", b"\x00\x00\x02\x1c")
    return (nib.Nifti2Image if two else nib.Nifti1Image).from_bytes(raw)


def _nifti_file_geometry(asset: Path | Asset) -> Geometry:
    name = asset.name if isinstance(asset, Path) else asset.path.name
    try:
        # Reads the header only.
        image = nib.load(str(asset)) if isinstance(asset, Path) else _load(asset)
    except VolumeError:
        raise
    except Exception as error:
        raise VolumeError(f"{name} is not a readable NIfTI file: {error}") from None
    shape = _volume_shape(tuple(int(n) for n in image.shape)[:3])
    size = shape[0] * shape[1] * shape[2] * np.dtype(image.get_data_dtype()).itemsize
    if size > _MAX_BYTES:
        raise VolumeError(f"{name} declares more than 2 GiB of voxels")
    return _image_geometry(image, shape)


# --- NRRD (§5) ----------------------------------------------------------------------------------

_NRRD_TYPES = {
    name: dtype
    for dtype, names in (
        ("i1", "signed char,int8,int8_t"),
        ("u1", "uchar,unsigned char,uint8,uint8_t"),
        ("i2", "short,short int,signed short,signed short int,int16,int16_t"),
        ("u2", "ushort,unsigned short,unsigned short int,uint16,uint16_t"),
        ("i4", "int,signed int,int32,int32_t"),
        ("u4", "uint,unsigned int,uint32,uint32_t"),
        (
            "i8",
            "longlong,long long,long long int,signed long long,signed long long int,int64,int64_t",
        ),
        ("u8", "ulonglong,unsigned long long,unsigned long long int,uint64,uint64_t"),
        ("f4", "float"),
        ("f8", "double"),
    )
    for name in names.split(",")
}
_SPACES: dict[str, Any] = {
    "right-anterior-superior": _flip,
    "ras": _flip,
    "left-posterior-superior": _identity,
    "lps": _identity,
}


@dataclass(frozen=True)
class _Nrrd:
    fields: dict[str, str]
    data_at: int
    geometry: Geometry
    dtype: np.dtype[Any]
    volumes: int = 1
    """How many 3D volumes the file holds: the size of a 4D file's non-spatial axis (§7)."""
    list_axis: int | None = None
    """The non-spatial axis of a 4D file: 0 (volumes interleaved) or 3 (one after another)."""


def _nrrd_vectors(value: str | None, field: str) -> list[Vec3 | None]:
    """``(x,y,z)`` vectors of an NRRD field; ``none`` (an axis that is not spatial) is None."""
    vectors: list[Vec3 | None] = []
    for match in re.finditer(r"\(([^)]*)\)|none", value or ""):
        if match.group(1) is None:
            vectors.append(None)
            continue
        try:
            x, y, z = (float(v) for v in match.group(1).split(","))
        except ValueError:
            raise VolumeError(f"invalid {field}") from None
        if not all(math.isfinite(v) for v in (x, y, z)):
            raise VolumeError(f"invalid {field}")
        vectors.append((x, y, z))
    return vectors


def _nrrd(raw: bytes) -> _Nrrd:
    """An attached NRRD's header, its canonical geometry (§5) and voxel type, as the web app's
    reader parses them. A 4D NRRD whose first or last axis alone is not spatial (``none`` in its
    space directions) holds one volume per index along that axis (§7)."""
    fields: dict[str, str] = {}
    at = 0
    line = 0
    while True:
        newline = raw.find(b"\n", at)
        if newline == -1:
            raise VolumeError("the NRRD has no data")
        text = raw[at:newline].decode("latin-1").removesuffix("\r")
        at = newline + 1
        if line == 0:
            if not (len(text) == 8 and text.startswith("NRRD000") and text[7] in "123456789"):
                raise VolumeError("not an NRRD file")
        elif text == "":
            break
        elif not text.startswith("#") and ":=" not in text.split(": ", 1)[0]:
            key, colon, value = text.partition(": ")
            if not colon or not key:
                raise VolumeError("not an NRRD header line")
            fields[key.lower().replace(" ", "")] = value
        line += 1
    if "datafile" in fields:
        raise VolumeError("a detached NRRD")
    to_lps = _SPACES.get(fields.get("space", "").strip().lower())
    if to_lps is None:
        raise VolumeError("only RAS and LPS spaces are read (§5)")
    sizes = fields.get("sizes", "").split()
    dimension = fields.get("dimension", "").strip()
    if dimension not in ("3", "4") or len(sizes) != int(dimension):
        raise VolumeError("only 3D NRRD volumes, or 4D ones of 3D volumes, are read")
    try:
        dimensions = [int(n) for n in sizes]
    except ValueError:
        raise VolumeError("invalid sizes") from None
    if any(n < 1 for n in dimensions):
        raise VolumeError("invalid sizes")
    kind = _NRRD_TYPES.get(" ".join(fields.get("type", "").lower().split()))
    if kind is None:
        raise VolumeError(f"NRRD type {fields.get('type')}")
    big = fields.get("endian", "little").strip().lower() == "big"
    dtype = np.dtype(kind).newbyteorder(">" if big else "<")
    vectors = _nrrd_vectors(fields.get("spacedirections"), "space directions")
    if len(vectors) != len(dimensions):
        raise VolumeError("space directions must have a vector or none per axis")
    lists = [axis for axis, vector in enumerate(vectors) if vector is None]
    list_axis: int | None = None
    if len(dimensions) == 4:
        if len(lists) != 1 or lists[0] not in (0, 3):
            raise VolumeError("a 4D NRRD needs its first or last axis, alone, not spatial")
        list_axis = lists[0]
    elif lists:
        raise VolumeError("space directions: an axis is not spatial")
    directions = [vector for vector in vectors if vector is not None]
    spatial = [n for axis, n in enumerate(dimensions) if axis != list_axis]
    origins = (
        _nrrd_vectors(fields.get("spaceorigin"), "space origin")
        if "spaceorigin" in fields
        else [(0.0, 0.0, 0.0)]
    )
    origin = origins[0] if len(origins) == 1 else None
    if origin is None:
        raise VolumeError("invalid space origin")
    geometry = _geometry(spatial, directions, origin, to_lps)
    volumes = 1 if list_axis is None else dimensions[list_axis]
    if geometry.voxels * volumes * dtype.itemsize > _MAX_BYTES:
        raise VolumeError("the NRRD declares more than 2 GiB of voxels")
    return _Nrrd(fields, at, geometry, dtype, volumes, list_axis)


def _nrrd_voxels(raw: bytes, nrrd: _Nrrd, volume: int = 0) -> npt.NDArray[Any]:
    """Volume ``volume`` of an NRRD whose header was checked, as ``[i, j, k]`` (i fastest in the
    file); gzip data is inflated no further than the header declares (L4)."""
    if not 0 <= volume < nrrd.volumes:
        raise VolumeError(f"the NRRD holds no volume {volume}")
    count = nrrd.geometry.voxels * nrrd.volumes
    size = count * nrrd.dtype.itemsize
    data = memoryview(raw)[nrrd.data_at :]
    encoding = nrrd.fields.get("encoding", "").strip().lower()
    if encoding == "raw":
        if len(data) < size:
            raise VolumeError("the NRRD's voxel data is truncated")
        values = np.frombuffer(data, nrrd.dtype, count)
    elif encoding in ("gzip", "gz"):
        inflater = zlib.decompressobj(wbits=16 + zlib.MAX_WBITS)
        try:
            out = inflater.decompress(data, size + _INFLATE_SLACK + 1)
        except zlib.error as error:
            raise VolumeError(f"the NRRD's gzip data is corrupt: {error}") from None
        if len(out) > size + _INFLATE_SLACK:
            raise VolumeError("the gzip data inflates past the size the NRRD declares")
        if len(out) < size:
            raise VolumeError("the NRRD's voxel data is truncated")
        values = np.frombuffer(out, nrrd.dtype, count)
    elif encoding in ("text", "txt", "ascii"):
        words = bytes(data).split(maxsplit=count)[:count]
        try:
            numbers = [float(w) for w in words]
        except ValueError:
            raise VolumeError("the NRRD's text data is not numbers") from None
        if len(numbers) < count or not all(math.isfinite(v) for v in numbers):
            raise VolumeError("the NRRD's text data is truncated")
        values = np.asarray(numbers, dtype=np.float64)
    elif encoding == "hex":
        # Uploads de-identified before NRRD hex data was rewritten kept it; newer ones are raw.
        digits = bytes(data).translate(None, b" \t\n\r\v\f")[: 2 * size]
        try:
            decoded = bytes.fromhex(digits.decode("ascii"))
        except (UnicodeDecodeError, ValueError):
            raise VolumeError("the NRRD's hex data is not hex") from None
        if len(decoded) < size:
            raise VolumeError("the NRRD's voxel data is truncated")
        values = np.frombuffer(decoded, nrrd.dtype, count)
    else:
        raise VolumeError(f"NRRD encoding {encoding}")
    native = values.astype(values.dtype.newbyteorder("="), copy=False)
    if nrrd.list_axis == 0:
        native = native[volume :: nrrd.volumes]
    elif nrrd.list_axis == 3:
        n = nrrd.geometry.voxels
        native = native[volume * n : (volume + 1) * n]
    return native.reshape(nrrd.geometry.dimensions, order="F")


def _read_nrrd(asset: Asset) -> _Nrrd:
    try:
        raw = asset.read_bytes()
    except OSError as error:
        raise VolumeError(f"{asset.id} cannot be read: {error}") from None
    return _nrrd(raw)


# --- DICOM (§3) ---------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Frame:
    """One slice of a DICOM series: an instance, or a frame of a multi-frame instance."""

    asset: int
    """Index of the instance among the series' DICOM datasets."""
    frame: int
    position: Vec3
    orientation: tuple[float, ...]
    pixel_spacing: tuple[float, float]
    thickness: float | None
    slope: float
    intercept: float


def _item(sequence: Any) -> Any:
    return sequence[0] if sequence else None


def _attribute(groups: Sequence[Any], sequence: str, keyword: str) -> Any:
    """``keyword`` of the first item of ``sequence`` in the first functional group that has
    it (per-frame first, then shared)."""
    for group in groups:
        item = _item(getattr(group, sequence, None)) if group is not None else None
        value = getattr(item, keyword, None) if item is not None else None
        if value is not None and value != "":
            return value
    return None


def _numbers(value: Any, count: int, what: str) -> tuple[float, ...]:
    try:
        numbers = tuple(float(v) for v in value)
    except (TypeError, ValueError):
        raise VolumeError(f"{what} is not {count} numbers") from None
    if len(numbers) != count or not all(math.isfinite(v) for v in numbers):
        raise VolumeError(f"{what} is not {count} numbers")
    return numbers


def _frames(dataset: Any, asset: int, frames: int) -> list[_Frame]:
    """The slices of one dataset: its own placement, or each frame's from the Per-frame and
    Shared Functional Groups (Plane Position, Plane Orientation, Pixel Measures, Pixel Value
    Transformation) of an enhanced multi-frame object."""
    shared = _item(getattr(dataset, "SharedFunctionalGroupsSequence", None))
    per_frame = getattr(dataset, "PerFrameFunctionalGroupsSequence", None)
    if frames > 1 and (per_frame is None or len(per_frame) != frames):
        raise VolumeError("a multi-frame instance without per-frame positions")
    out: list[_Frame] = []
    for f in range(frames):
        groups = [per_frame[f] if per_frame is not None else None, shared]

        def get(sequence: str, keyword: str, groups: list[Any] = groups) -> Any:
            value = _attribute(groups, sequence, keyword)
            return value if value is not None else getattr(dataset, keyword, None)

        position = get("PlanePositionSequence", "ImagePositionPatient")
        orientation = get("PlaneOrientationSequence", "ImageOrientationPatient")
        if position is None or orientation is None:
            raise VolumeError("an instance lacks its position or orientation")
        spacing = get("PixelMeasuresSequence", "PixelSpacing")
        thickness = get("PixelMeasuresSequence", "SliceThickness")
        slope = get("PixelValueTransformationSequence", "RescaleSlope")
        intercept = get("PixelValueTransformationSequence", "RescaleIntercept")
        x, y, z = _numbers(position, 3, "Image Position (Patient)")
        row_spacing, column_spacing = (
            _numbers(spacing, 2, "Pixel Spacing") if spacing is not None else (1.0, 1.0)
        )
        out.append(
            _Frame(
                asset,
                f,
                (x, y, z),
                _numbers(orientation, 6, "Image Orientation (Patient)"),
                (row_spacing, column_spacing),
                float(thickness) if thickness not in (None, "") else None,
                float(slope or 1),
                float(intercept or 0),
            )
        )
    return out


def _unit(v: Sequence[float]) -> Vec3:
    n = math.sqrt(sum(c * c for c in v))
    if n == 0:
        raise VolumeError("a zero direction")
    return (v[0] / n, v[1] / n, v[2] / n)


def _cross(a: Vec3, b: Vec3) -> Vec3:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _dot(a: Sequence[float], b: Sequence[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


def dicom_geometry(
    slices: Sequence[tuple[Sequence[float], Sequence[float], Sequence[float]]],
    rows: int,
    columns: int,
    thickness: float | None = None,
) -> tuple[Geometry, list[int]]:
    """The canonical geometry of a DICOM series (§3), from each slice's Image Position (Patient),
    Image Orientation (Patient) and Pixel Spacing (row, column), with the slices' indices in k
    order. The web app's ``dicomVolume`` computes the same from the assets' metadata. Raises
    :class:`VolumeError` for a series that is not one regular volume."""
    if not slices:
        raise VolumeError("the series has no slices")
    _, first_iop, (row_spacing, column_spacing) = slices[0]
    for _, iop, (rs, cs) in slices:
        if (
            abs(rs - row_spacing) > eps_mm(row_spacing)
            or abs(cs - column_spacing) > eps_mm(column_spacing)
            or any(abs(a - b) > EPS_DIR for a, b in zip(iop, first_iop, strict=True))
        ):
            raise VolumeError("the slices' pixel spacing or orientation differ (§3.1)")
    r = _unit(first_iop[:3])
    c = _unit(first_iop[3:])
    if abs(_dot(r, c)) > EPS_DIR:
        raise VolumeError("the orientation is not orthogonal (§3.1)")
    n = _unit(_cross(r, c))
    order = sorted(range(len(slices)), key=lambda m: _dot(n, slices[m][0]))
    along = [_dot(n, slices[m][0]) for m in order]
    head = slices[order[0]][0]
    count = len(slices)
    slice_spacing = thickness if thickness is not None and thickness > 0 else 1.0
    if count > 1:
        slice_spacing = (along[-1] - along[0]) / (count - 1)
        eps = eps_mm(slice_spacing)
        for m in range(1, count):
            step = along[m] - along[m - 1]
            if step < eps:
                raise VolumeError("slices at the same position: more than one volume (§3.3)")
            if abs(step - slice_spacing) > eps:
                raise VolumeError("irregular slice spacing (§3.4)")
        for m, d in zip(order, along, strict=True):
            position = slices[m][0]
            off = [position[a] - head[a] - (d - along[0]) * n[a] for a in range(3)]
            if math.sqrt(sum(v * v for v in off)) > eps:
                raise VolumeError("the slices are not stacked along the normal: a tilt (§3.4)")
    geometry = Geometry(
        (columns, rows, count),
        (column_spacing, row_spacing, slice_spacing),
        (float(head[0]), float(head[1]), float(head[2])),
        (r, c, n),
    )
    return geometry, order


def _dicom_series(
    series: Entity, geometry: Geometry | None, assets: Sequence[Asset] | None = None
) -> Volume:
    import pydicom  # only DICOM series need it

    datasets: list[tuple[Asset, Any]] = []
    for asset in series.assets if assets is None else assets:
        if asset.format != "dicom":
            continue
        # From memory: a file object's read() allocates the length an element claims before
        # finding the file shorter (review finding L4); a BytesIO returns what there is.
        try:
            datasets.append((asset, pydicom.dcmread(BytesIO(asset.read_bytes()))))
        except Exception as error:
            raise VolumeError(f"{asset.id} is not a readable DICOM file: {error}") from None
    if not datasets:
        raise VolumeError(f"series {series.id} has no DICOM instances")

    # Every frame's size before decoding any: decoders allocate what Rows and Columns say.
    rows = int(getattr(datasets[0][1], "Rows", 0) or 0)
    columns = int(getattr(datasets[0][1], "Columns", 0) or 0)
    if geometry is not None:
        columns, rows = geometry.dimensions[0], geometry.dimensions[1]
    total = 0
    frames: list[_Frame] = []
    for index, (asset, dataset) in enumerate(datasets):
        count = int(getattr(dataset, "NumberOfFrames", 1) or 1)
        bits = int(getattr(dataset, "BitsAllocated", 0) or 0)
        if (
            int(getattr(dataset, "Rows", 0) or 0) != rows
            or int(getattr(dataset, "Columns", 0) or 0) != columns
            or int(getattr(dataset, "SamplesPerPixel", 1) or 1) != 1
            or bits not in (1, 8, 16, 32, 64)
            or not 1 <= rows <= _MAX_FRAME_SIDE
            or not 1 <= columns <= _MAX_FRAME_SIDE
            or count < 1
        ):
            raise VolumeError(f"{asset.id}'s frames are not slices of the series' geometry")
        total += count
        if geometry is not None and total > geometry.dimensions[2]:
            raise VolumeError("the instances hold more slices than the geometry's dimensions")
        if total * rows * columns * max(bits // 8, 1) > _MAX_BYTES:
            raise VolumeError("the instances declare more than 2 GiB of pixel data")
        frames.extend(_frames(dataset, index, count))

    found, order = dicom_geometry(
        [(f.position, f.orientation, f.pixel_spacing) for f in frames],
        rows,
        columns,
        frames[0].thickness,
    )
    if geometry is not None and found.dimensions[2] == 1:
        # One slice: its spacing along the normal is Slice Thickness (§3.4), which the asset
        # metadata the web app computes the geometry from does not carry.
        x, y, _ = found.spacing
        found = Geometry(
            found.dimensions, (x, y, geometry.spacing[2]), found.origin, found.direction
        )
    if geometry is None:
        geometry = found
    elif found.dimensions != geometry.dimensions:
        raise VolumeError(f"the instances make {found.dimensions}, not the geometry's dimensions")
    elif not geometry.same_as(found):
        raise VolumeError("the instances make another geometry than the series' metadata")

    data = np.empty(geometry.dimensions, dtype=np.float32)
    decoded: dict[int, npt.NDArray[Any]] = {}
    for k, m in enumerate(order):
        frame = frames[m]
        asset, dataset = datasets[frame.asset]
        if frame.asset not in decoded:
            try:
                pixels = np.asarray(dataset.pixel_array)
            except Exception as error:  # decoders raise many types on bad frames
                raise VolumeError(f"{asset.id}'s frames cannot be read: {error}") from None
            decoded[frame.asset] = pixels.reshape((-1, rows, columns))
        stack = decoded[frame.asset]
        if stack.shape[0] <= frame.frame:
            raise VolumeError(f"{asset.id} holds fewer frames than it declares")
        # pixel_array is [row, column]; voxel [i, j] is column i, row j (§3.5).
        values = stack[frame.frame].astype(np.float32) * frame.slope + frame.intercept
        data[:, :, k] = values.T
    return Volume(data, geometry)


# --- Series -------------------------------------------------------------------------------------


def _single_file(series: Entity, fmt: str) -> Asset:
    files = [a for a in series.assets if a.format == fmt]
    if len(files) != 1:
        raise VolumeError(f"series {series.id} has {len(files)} {fmt.upper()} files, not one")
    return files[0]


def file_geometry(asset: Asset) -> Geometry:
    """The canonical geometry a NIfTI or NRRD asset's header declares (§4, §5), without reading
    its voxels: what the uploading web app writes into the series' metadata."""
    if asset.format == "nifti":
        return _nifti_file_geometry(asset)
    if asset.format == "nrrd":
        return _read_nrrd(asset).geometry
    raise VolumeError(f"{asset.id} is {asset.format}, not NIfTI or NRRD")


def _fallback(series: Entity, job: Job | None, source: str) -> None:
    message = (
        f"series {series.id} has no volume geometry in its metadata: using the geometry "
        f"{source} declares"
    )
    if job is not None:
        job.log(message, "warning")


_KEY_FIELDS = (
    "echoNumber",
    "temporalPosition",
    "diffusionBValue",
    "diffusionDirection",
    "triggerTime",
)


def series_volumes(series: Entity) -> list[dict[str, Any]]:
    """The keys of a series' volumes, when it holds several (volume-v1.md §7): what tells each
    apart (``echoNumber``, ``temporalPosition``, ``diffusionBValue``, ``diffusionDirection``,
    ``triggerTime``, or a 4D NIfTI or NRRD file's ``index``), volume 0 first. Empty for a series of
    one volume."""
    value = series.meta.get("volumes")
    return [dict(key) for key in value] if isinstance(value, list) else []


def _volume_assets(series: Entity, key: Mapping[str, Any]) -> list[Asset]:
    """The DICOM instances of the volume ``key`` names: their values of the kept attributes (the
    fields any of the series' keys has) are exactly the key (§7)."""
    kept = {field for k in series_volumes(series) for field in k if field in _KEY_FIELDS}

    def own(asset: Asset) -> dict[str, Any]:
        dicom = (asset.meta or {}).get("dicom") or {}
        return {field: dicom[field] for field in kept if field in dicom}

    wanted = {field: key[field] for field in kept if field in key}
    return [a for a in series.assets if a.format == "dicom" and own(a) == wanted]


def _nifti_volume(asset: Asset, geometry: Geometry, volume: int) -> npt.NDArray[Any]:
    """Volume ``volume`` of a 4D NIfTI file that lies on ``geometry`` (§7): the header is checked
    before any voxel is read, and only that volume's voxels are."""
    path = asset.path
    try:
        image = _load(asset)
        shape = tuple(int(n) for n in image.shape)
        if len(shape) != 4 or not 0 <= volume < shape[3]:
            raise VolumeError(f"{path.name} holds no volume {volume}")
        dimensions = _volume_shape(shape[:3])
        if dimensions != geometry.dimensions:
            raise VolumeError(f"{path.name} does not lie on the series' geometry")
        if not geometry.same_as(_image_geometry(image, dimensions)):
            raise VolumeError(f"{path.name} does not lie on the series' geometry")
        return np.asanyarray(image.dataobj[..., volume])
    except VolumeError:
        raise
    except Exception as error:  # nibabel raises many types on bad headers
        raise VolumeError(f"{path.name} is not a readable NIfTI file: {error}") from None


def load_series(series: Entity, job: Job | None = None, volume: int = 0) -> Volume:
    """A volume series as an ``[i, j, k]`` array on its canonical geometry.

    The geometry comes from the series' metadata, which the uploading web app writes, and every
    file must lie on it. A series without one (uploaded before series recorded their
    geometry, or a multi-frame DICOM series uploaded before that geometry was recorded) is
    read on the geometry its one NIfTI or NRRD file declares, or its DICOM instances make
    (§3); ``job``, when given, gets a warning line saying so.

    A series of several volumes (echoes, phases, diffusion directions, a 4D NIfTI or NRRD file;
    :func:`series_volumes`, volume-v1.md §7) gives volume ``volume``, the first by default. Its
    annotations (voxel selectors, labelmaps) lie on the series' geometry, which is volume 0's; a
    DICOM volume other than the first is read on the geometry its instances make."""
    if series.kind != "series":
        raise VolumeError("only a series is a volume")
    geometry = series.geometry
    formats = {a.format for a in series.assets}
    keys = series_volumes(series)
    if volume != 0 and not 0 <= volume < len(keys):
        raise VolumeError(f"series {series.id} has no volume {volume}")
    if "nifti" in formats:
        asset = _single_file(series, "nifti")
        if geometry is None:
            geometry = _nifti_file_geometry(asset)
            _fallback(series, job, "its NIfTI file")
        if keys or len(_load(asset).shape) == 4:
            return Volume(_nifti_volume(asset, geometry, volume), geometry)
        if asset.data is None:
            return Volume(read_aligned(asset.path, geometry), geometry)
        try:
            return Volume(aligned(_load(asset), geometry), geometry)
        except VolumeError:
            raise
        except Exception as error:  # nibabel raises many types on bad headers
            raise VolumeError(f"{asset.id} is not a readable NIfTI file: {error}") from None
    if "nrrd" in formats:
        asset = _single_file(series, "nrrd")
        try:
            raw = asset.read_bytes()
        except OSError as error:
            raise VolumeError(f"{asset.id} cannot be read: {error}") from None
        nrrd = _nrrd(raw)
        if geometry is None:
            geometry = nrrd.geometry
            _fallback(series, job, "its NRRD file")
        elif not geometry.same_as(nrrd.geometry):
            raise VolumeError(f"{asset.id} does not lie on the series' geometry")
        return Volume(_nrrd_voxels(raw, nrrd, volume), geometry)
    if "dicom" in formats:
        if keys:
            instances = _volume_assets(series, keys[volume])
            if not instances:
                raise VolumeError(f"series {series.id} has no instances of volume {volume}")
            return _dicom_series(series, geometry if volume == 0 else None, instances)
        read = _dicom_series(series, geometry)
        if geometry is None:
            _fallback(series, job, "its DICOM instances")
        return read
    raise VolumeError(
        f"series {series.id} holds {sorted(map(str, formats))}, not NIfTI, NRRD or DICOM"
    )


def to_nifti(volume: Volume, path: Path) -> Path:
    """Writes the volume as a NIfTI file with the geometry's RAS affine, for NIfTI tools."""
    affine = np.array(volume.geometry.ras_affine())
    image = nib.Nifti1Image(volume.data, affine)
    image.set_sform(affine, code=1)
    image.set_qform(affine, code=1)
    image.header.set_xyzt_units("mm")
    nib.save(image, str(path))
    return path


def nifti_bytes(volume: Volume) -> bytes:
    """The volume as a gzipped NIfTI-1 file in memory, with the geometry's RAS affine (sform and
    qform) and no gzip time stamp, so the same volume gives the same bytes. Integer values are
    kept as ``int16`` (or ``int32``) when they fit, as scanners store them; others as
    ``float32``."""
    data = np.asarray(volume.data)
    if data.dtype.kind == "f":
        finite = bool(np.isfinite(data).all())
        if finite and data.size and bool((data == np.round(data)).all()):
            low, high = float(data.min()), float(data.max())
            if low >= -32768 and high <= 32767:
                data = data.astype(np.int16)
            elif low >= -(2**31) and high < 2**31:
                data = data.astype(np.int32)
        else:
            data = data.astype(np.float32)
    affine = np.array(volume.geometry.ras_affine())
    image = nib.Nifti1Image(data, affine)
    image.set_sform(affine, code=1)
    image.set_qform(affine, code=1)
    image.header.set_xyzt_units("mm")
    return gzip.compress(image.to_bytes(), compresslevel=6, mtime=0)


def labelmap_bytes(geometry: Geometry, mask: npt.NDArray[Any]) -> bytes:
    """A mask ``[i, j, k]`` of label values as the plaintext of a labelmap asset (§6)."""
    if tuple(mask.shape) != geometry.dimensions:
        raise VolumeError(f"the mask is {mask.shape}, the geometry {geometry.dimensions}")
    values = np.asarray(mask)
    if values.size and (values.min() < 0 or values.max() > 65535):
        raise VolumeError("label values are 0 to 65535")
    wide = bool(values.size) and int(values.max()) > 255
    dtype = np.dtype("<u2") if wide else np.dtype("u1")
    voxels = values.astype(dtype).tobytes(order="F")
    return write_labelmap(geometry, voxels, "uint16" if wide else "uint8")
