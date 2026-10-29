"""Canonical volume geometry and labelmap files (specs/geometry/volume-v1.md).

A ``ygg.segmentation.labelmap@1`` result references an asset whose plaintext is a gzipped
single-file NIfTI-1 image on the target series' canonical geometry (§6). :func:`write_labelmap`
writes exactly that from voxel bytes; :func:`read_labelmap` reads one back and checks it against a
geometry, as §6 requires of readers. Standard library only: numpy users pass
``mask.astype(numpy.uint8).tobytes(order="F")`` for an ``[i, j, k]`` array.
"""

from __future__ import annotations

import gzip
import math
import struct
import sys
import zlib
from array import array
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

__all__ = [
    "EPS_DIR",
    "Datatype",
    "Geometry",
    "Labelmap",
    "LabelmapError",
    "LabelmapHeader",
    "eps_mm",
    "header_limit",
    "nifti_header",
    "read_header",
    "read_labelmap",
    "write_labelmap",
]

Vec3 = tuple[float, float, float]
Datatype = Literal["uint8", "uint16"]

EPS_DIR = 1e-4
"""Tolerance for direction cosines (§2)."""

_HEADER = 348
_VOX_OFFSET = 352
_CODES: dict[Datatype, tuple[int, int]] = {"uint8": (2, 8), "uint16": (512, 16)}
_UNITS_TO_MM = {1: 1000.0, 2: 1.0, 3: 0.001}
_INFLATE_SLACK = 64 * 1024
"""Bytes a mask may inflate past what its header (or its target) declares; more fails (L4)."""
_MAX_INFLATED = 2**31
"""The most a mask may declare or inflate to: 2 GiB."""


def eps_mm(spacing: float) -> float:
    """Tolerance for positions and spacings (§2): ``max(0.01 mm, 0.01·s)``."""
    return max(0.01, 0.01 * spacing)


class LabelmapError(ValueError):
    """A labelmap file that is not one, or not on the expected geometry."""

    def __init__(self, code: Literal["format", "datatype", "geometry"], message: str) -> None:
        super().__init__(message)
        self.code = code


def _flip(v: Sequence[float]) -> Vec3:
    """RAS ↔ LPS (§4), in floats (so a zero flips to -0.0 as in the web app's writer)."""
    return (-float(v[0]), -float(v[1]), float(v[2]))


def _scaled(v: Sequence[float], s: float) -> Vec3:
    return (v[0] * s, v[1] * s, v[2] * s)


def _vec3(value: object, what: str) -> Vec3:
    if not isinstance(value, Sequence) or len(value) != 3:
        raise ValueError(f"{what} needs three numbers")
    x, y, z = (float(v) for v in value)
    return (x, y, z)


@dataclass(frozen=True)
class Geometry:
    """A canonical geometry (§2): ``LPS(i, j, k) = origin + Σ index·spacing·direction``."""

    dimensions: tuple[int, int, int]
    spacing: Vec3
    origin: Vec3
    direction: tuple[Vec3, Vec3, Vec3]

    @classmethod
    def from_json(cls, value: Mapping[str, Any]) -> Geometry:
        """A ``VolumeGeometry`` document, as series metadata carries it."""
        dims = value["dimensions"]
        if (
            not isinstance(dims, Sequence)
            or len(dims) != 3
            or not all(isinstance(n, int) and n >= 1 for n in dims)
        ):
            raise ValueError("dimensions need three positive integers")
        direction = value["direction"]
        if not isinstance(direction, Sequence) or len(direction) != 3:
            raise ValueError("direction needs three vectors")
        return cls(
            (dims[0], dims[1], dims[2]),
            _vec3(value["spacing"], "spacing"),
            _vec3(value["origin"], "origin"),
            (
                _vec3(direction[0], "direction"),
                _vec3(direction[1], "direction"),
                _vec3(direction[2], "direction"),
            ),
        )

    @classmethod
    def pixel(cls, width: int, height: int) -> Geometry:
        """The pixel grid of a 2D image (§6, 2D targets): ``width`` x ``height`` x 1, unit
        spacing, zero origin, identity directions, so voxel ``[x, y, 0]`` is pixel ``[x, y]``.
        ``width`` and ``height`` are the stored image's (DICOM Columns and Rows, or the picture's
        size before its EXIF orientation); an asset-level labelmap lies on it."""
        if width < 1 or height < 1:
            raise ValueError("an image has at least one pixel")
        return cls(
            (width, height, 1),
            (1.0, 1.0, 1.0),
            (0.0, 0.0, 0.0),
            ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)),
        )

    def to_json(self) -> dict[str, Any]:
        return {
            "dimensions": list(self.dimensions),
            "spacing": list(self.spacing),
            "origin": list(self.origin),
            "direction": [list(d) for d in self.direction],
        }

    @property
    def voxels(self) -> int:
        i, j, k = self.dimensions
        return i * j * k

    def ras_affine(self) -> list[list[float]]:
        """The 4x4 voxel-to-RAS affine of the geometry (§6), as rows."""
        axes = [_flip(d) for d in self.direction]
        offset = _flip(self.origin)
        rows = [[axes[c][r] * self.spacing[c] for c in range(3)] + [offset[r]] for r in range(3)]
        return [*rows, [0.0, 0.0, 0.0, 1.0]]

    def same_as(self, other: Geometry) -> bool:
        """Equal within §6's tolerances: dimensions exactly, origin and spacing within
        ``eps_mm`` of the spacing, directions within :data:`EPS_DIR`."""
        if self.dimensions != other.dimensions:
            return False
        smallest = min(self.spacing)
        for axis in range(3):
            s = self.spacing[axis]
            if abs(s - other.spacing[axis]) > eps_mm(s):
                return False
            if abs(self.origin[axis] - other.origin[axis]) > eps_mm(smallest):
                return False
            for c in range(3):
                if abs(self.direction[axis][c] - other.direction[axis][c]) > EPS_DIR:
                    return False
        return True


def _quaternion(columns: Sequence[Vec3]) -> tuple[Vec3, int]:
    """The NIfTI quaternion (b, c, d) and qfac of an orthonormal rotation given by its columns
    (nifti1_io's ``mat44_to_quatern``): a left-handed one gets qfac -1, third column negated."""
    c0, c1, c2 = columns
    det = (
        c0[0] * (c1[1] * c2[2] - c2[1] * c1[2])
        - c1[0] * (c0[1] * c2[2] - c2[1] * c0[2])
        + c2[0] * (c0[1] * c1[2] - c1[1] * c0[2])
    )
    qfac = -1 if det < 0 else 1
    third = (-c2[0], -c2[1], -c2[2]) if qfac < 0 else c2
    m = (c0, c1, third)

    def r(row: int, column: int) -> float:
        return m[column - 1][row - 1]

    a = r(1, 1) + r(2, 2) + r(3, 3) + 1
    if a > 0.5:
        a = 0.5 * math.sqrt(a)
        b = 0.25 * (r(3, 2) - r(2, 3)) / a
        c = 0.25 * (r(1, 3) - r(3, 1)) / a
        d = 0.25 * (r(2, 1) - r(1, 2)) / a
    else:
        xd = 1 + r(1, 1) - (r(2, 2) + r(3, 3))
        yd = 1 + r(2, 2) - (r(1, 1) + r(3, 3))
        zd = 1 + r(3, 3) - (r(1, 1) + r(2, 2))
        if xd > 1:
            b = 0.5 * math.sqrt(xd)
            c = 0.25 * (r(1, 2) + r(2, 1)) / b
            d = 0.25 * (r(1, 3) + r(3, 1)) / b
            a = 0.25 * (r(3, 2) - r(2, 3)) / b
        elif yd > 1:
            c = 0.5 * math.sqrt(yd)
            b = 0.25 * (r(1, 2) + r(2, 1)) / c
            d = 0.25 * (r(2, 3) + r(3, 2)) / c
            a = 0.25 * (r(1, 3) - r(3, 1)) / c
        else:
            d = 0.5 * math.sqrt(zd)
            b = 0.25 * (r(1, 3) + r(3, 1)) / d
            c = 0.25 * (r(2, 3) + r(3, 2)) / d
            a = 0.25 * (r(2, 1) - r(1, 2)) / d
        if a < 0:
            b, c, d = -b, -c, -d
    return (b, c, d), qfac


def _quaternion_columns(b: float, c: float, d: float) -> tuple[Vec3, Vec3, Vec3]:
    a2 = 1 - (b * b + c * c + d * d)
    if a2 < 1e-7:
        # A 180° rotation: (b, c, d) is normalised and a is 0 (nifti1_io).
        length = math.sqrt(b * b + c * c + d * d)
        b, c, d, a2 = b / length, c / length, d / length, 0.0
    a = math.sqrt(a2)
    return (
        (a * a + b * b - c * c - d * d, 2 * (b * c + a * d), 2 * (b * d - a * c)),
        (2 * (b * c - a * d), a * a + c * c - b * b - d * d, 2 * (c * d + a * b)),
        (2 * (b * d + a * c), 2 * (c * d - a * b), a * a + d * d - c * c - b * b),
    )


def _nifti(geometry: Geometry, voxels: bytes, datatype: Datatype) -> bytes:
    code, bitpix = _CODES[datatype]
    header = bytearray(_VOX_OFFSET)
    struct.pack_into("<i", header, 0, _HEADER)
    struct.pack_into("<8h", header, 40, 3, *geometry.dimensions, 1, 1, 1, 1)
    struct.pack_into("<hh", header, 70, code, bitpix)
    axes = [_flip(d) for d in geometry.direction]
    quatern, qfac = _quaternion(axes)
    struct.pack_into("<8f", header, 76, qfac, *geometry.spacing, 0, 0, 0, 0)
    struct.pack_into("<3f", header, 108, _VOX_OFFSET, 1, 0)
    header[123] = 2  # millimetres, no time unit
    struct.pack_into("<hh", header, 252, 1, 1)
    offset = _flip(geometry.origin)
    struct.pack_into("<6f", header, 256, *quatern, *offset)
    for row in range(3):
        values = [axes[c][row] * geometry.spacing[c] for c in range(3)]
        struct.pack_into("<4f", header, 280 + 16 * row, *values, offset[row])
    header[344:348] = b"n+1\x00"
    return bytes(header) + voxels


def write_labelmap(
    geometry: Geometry, voxels: bytes | bytearray | memoryview, datatype: Datatype = "uint8"
) -> bytes:
    """The plaintext of a ``nifti+gzip`` labelmap asset (§6): voxel values on ``geometry``,
    i fastest, little-endian for ``uint16``. Value 0 is background."""
    data = memoryview(voxels).cast("B")
    width = 2 if datatype == "uint16" else 1
    if datatype not in _CODES:
        raise ValueError("a labelmap holds uint8 or uint16 voxels")
    if len(data) != geometry.voxels * width:
        raise ValueError("the voxels do not fill the geometry")
    return gzip.compress(_nifti(geometry, bytes(data), datatype), compresslevel=6, mtime=0)


@dataclass(frozen=True)
class Labelmap:
    geometry: Geometry
    """The file's geometry (§4), or the target's when one was given."""
    datatype: Datatype
    voxels: bytes
    """Voxel values, i fastest, little-endian for ``uint16``."""

    def values(self) -> set[int]:
        """The non-zero values present."""
        if self.datatype == "uint8":
            return set(self.voxels) - {0}
        count = len(self.voxels) // 2
        return set(struct.unpack(f"<{count}H", self.voxels)) - {0}

    def counts(self) -> dict[int, int]:
        """Voxels per non-zero value present (with numpy installed, counted by it)."""
        try:
            import numpy
        except ImportError:
            words: bytes | array[int] = self.voxels
            if self.datatype == "uint16":
                words = array("H", self.voxels)
                if sys.byteorder == "big":
                    words.byteswap()
            found = Counter(words)
        else:
            dtype = numpy.uint8 if self.datatype == "uint8" else numpy.dtype("<u2")
            bins = numpy.bincount(numpy.frombuffer(self.voxels, dtype=dtype))
            found = Counter({int(v): int(n) for v, n in enumerate(bins.tolist()) if n})
        found.pop(0, None)
        return dict(sorted(found.items()))


def _gunzip(data: bytes, limit: Callable[[bytes], int], head: int) -> bytes:
    """Inflates a gzip stream, failing once the output passes the limit ``limit`` reads from its
    first ``head`` bytes: inflation stops there (review finding L4)."""
    inflater = zlib.decompressobj(wbits=16 + zlib.MAX_WBITS)
    try:
        out = inflater.decompress(data, head)
        cap = min(limit(out), _MAX_INFLATED)
        if len(out) > cap:
            raise LabelmapError("format", "the mask inflates past what it declares")
        if not inflater.eof:
            out += inflater.decompress(inflater.unconsumed_tail, cap - len(out) + 1)
    except zlib.error as error:
        raise LabelmapError("format", f"not gzip: {error}") from None
    if len(out) > cap:
        raise LabelmapError("format", "the mask inflates past what it declares")
    if not inflater.eof:
        raise LabelmapError("format", "the gzip stream is truncated")
    return out


def _endian(data: bytes) -> str:
    if len(data) < _HEADER:
        raise LabelmapError("format", "too short for a NIfTI-1 header")
    if struct.unpack_from("<i", data, 0)[0] == _HEADER:
        return "<"
    if struct.unpack_from(">i", data, 0)[0] == _HEADER:
        return ">"
    raise LabelmapError("format", "not a NIfTI-1 header")


def _size(data: bytes, e: str) -> tuple[list[int], Datatype]:
    """The three dimensions and the datatype a header declares."""
    if data[344:347] not in (b"n+1", b"ni1"):
        raise LabelmapError("format", "not a NIfTI-1 header")
    dims = struct.unpack_from(f"{e}8h", data, 40)
    rank = dims[0]
    if not 1 <= rank <= 7:
        raise LabelmapError("format", "invalid dim[0]")
    size = [dims[a] if a <= rank else 1 for a in (1, 2, 3)]
    if any(n < 1 for n in size) or any(dims[a] > 1 for a in range(4, rank + 1)):
        raise LabelmapError("format", "a labelmap is a 3D image")
    datatype_code = struct.unpack_from(f"{e}h", data, 70)[0]
    by_code = {code: name for name, (code, _) in _CODES.items()}
    datatype = by_code.get(datatype_code)
    if datatype is None:
        raise LabelmapError("datatype", f"NIfTI datatype {datatype_code} is not uint8 or uint16")
    return size, datatype


@dataclass(frozen=True)
class LabelmapHeader:
    """What a labelmap's NIfTI-1 header declares (§4): its geometry, datatype, where its voxels
    start and its byte order (``<`` or ``>``)."""

    geometry: Geometry
    datatype: Datatype
    offset: int
    endian: str

    @property
    def width(self) -> int:
        return 2 if self.datatype == "uint16" else 1

    @property
    def end(self) -> int:
        """Where the voxels end: the inflated size the header declares."""
        return self.offset + self.geometry.voxels * self.width


def header_limit(head: bytes, target: Geometry | None = None) -> int:
    """The inflated size a gzipped labelmap may reach, read from its first 348 bytes (L4)."""
    e = _endian(head)
    size, datatype = _size(head, e)
    if target is not None and tuple(size) != target.dimensions:
        raise LabelmapError("geometry", "the labelmap does not lie on the target's geometry")
    vox_offset = struct.unpack_from(f"{e}f", head, 108)[0]
    start = int(vox_offset) if math.isfinite(vox_offset) else _VOX_OFFSET
    width = 2 if datatype == "uint16" else 1
    return max(start, _VOX_OFFSET) + size[0] * size[1] * size[2] * width + _INFLATE_SLACK


def read_header(data: bytes) -> LabelmapHeader:
    """Reads an inflated labelmap's header (at least its first 348 bytes) with the §4 reading of
    its affine: sform, else qform, else pixdim."""
    e = _endian(data)
    size, datatype = _size(data, e)
    finite = [
        *struct.unpack_from(f"{e}8f", data, 76),
        *struct.unpack_from(f"{e}3f", data, 108),
        *struct.unpack_from(f"{e}6f", data, 256),
        *struct.unpack_from(f"{e}12f", data, 280),
    ]
    if not all(math.isfinite(value) for value in finite):
        raise LabelmapError("format", "a header value is not finite")
    pixdim = struct.unpack_from(f"{e}8f", data, 76)
    vox_offset, slope, inter = struct.unpack_from(f"{e}3f", data, 108)
    if not (slope in (0.0, 1.0) and inter == 0.0):
        raise LabelmapError("datatype", "a labelmap is not scaled")
    units = _UNITS_TO_MM.get(data[123] & 0x07, 1.0)
    qform_code, sform_code = struct.unpack_from(f"{e}hh", data, 252)

    def positive(value: float) -> float:
        return value if value > 0 else 1.0

    columns: list[Vec3]
    if sform_code > 0:
        rows = [struct.unpack_from(f"{e}4f", data, 280 + 16 * r) for r in range(3)]
        columns = [(rows[0][c], rows[1][c], rows[2][c]) for c in range(3)]
        offset: Vec3 = (rows[0][3], rows[1][3], rows[2][3])
    elif qform_code > 0:
        b, c, d, ox, oy, oz = struct.unpack_from(f"{e}6f", data, 256)
        qfac = -1.0 if pixdim[0] < 0 else 1.0
        r0, r1, r2 = _quaternion_columns(b, c, d)
        columns = [
            _scaled(r0, positive(pixdim[1])),
            _scaled(r1, positive(pixdim[2])),
            _scaled(r2, positive(pixdim[3]) * qfac),
        ]
        offset = (ox, oy, oz)
    else:
        columns = [
            (positive(pixdim[1]), 0.0, 0.0),
            (0.0, positive(pixdim[2]), 0.0),
            (0.0, 0.0, positive(pixdim[3])),
        ]
        offset = (0.0, 0.0, 0.0)
    columns = [_scaled(col, units) for col in columns]
    spacing = tuple(math.sqrt(sum(v * v for v in col)) for col in columns)
    if any(s == 0 for s in spacing):
        raise LabelmapError("geometry", "a degenerate affine")
    direction = [_flip(_scaled(col, 1 / s)) for col, s in zip(columns, spacing, strict=True)]
    geometry = Geometry(
        (size[0], size[1], size[2]),
        (spacing[0], spacing[1], spacing[2]),
        _flip(_scaled(offset, units)),
        (direction[0], direction[1], direction[2]),
    )
    for a in range(3):
        for b_ in range(a, 3):
            dot = sum(geometry.direction[a][i] * geometry.direction[b_][i] for i in range(3))
            if abs(dot - (1.0 if a == b_ else 0.0)) > EPS_DIR:
                raise LabelmapError("geometry", "the affine is not orthonormal")
    start = int(vox_offset) if vox_offset >= _VOX_OFFSET else _VOX_OFFSET
    return LabelmapHeader(geometry, datatype, start, e)


def nifti_header(geometry: Geometry, datatype: Datatype = "uint8") -> bytes:
    """The header (and the 4 bytes of extension flags before the voxels) :func:`write_labelmap`
    writes for ``geometry``: what a streamed labelmap starts with."""
    return _nifti(geometry, b"", datatype)


def read_labelmap(data: bytes, target: Geometry | None = None) -> Labelmap:
    """Reads a labelmap's plaintext (``.nii.gz`` or ``.nii``) with the §4 reading of its affine
    (sform, else qform, else pixdim). With ``target``, the file must lie on that geometry (§6).
    A gzipped mask is inflated no further than its header (and the target) allow."""
    if data[:2] == b"\x1f\x8b":
        data = _gunzip(data, lambda head: header_limit(head, target), _HEADER)
    header = read_header(data)
    geometry = header.geometry
    if len(data) < header.end:
        raise LabelmapError("format", "the file holds fewer voxels than its dimensions")
    voxels = data[header.offset : header.end]
    if header.endian == ">" and header.width == 2:
        count = geometry.voxels
        voxels = struct.pack(f"<{count}H", *struct.unpack(f">{count}H", voxels))
    if target is not None:
        if not target.same_as(geometry):
            raise LabelmapError("geometry", "the labelmap does not lie on the target's geometry")
        geometry = target
    return Labelmap(geometry, header.datatype, bytes(voxels))
