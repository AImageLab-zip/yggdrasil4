"""NIfTI labelmaps restricted to the selected labels (``specs/export/native-v1.md`` §8).

A labelmap asset's plaintext is a gzipped NIfTI-1 image on its series' canonical geometry
(``specs/geometry/volume-v1.md`` §6). :func:`restrict` reads one in windows, keeps the voxel
values of the selected labels (every other value becomes 0) and writes a new gzipped NIfTI whose
header is the canonical one of the series' geometry, so its affine is the series' exactly.

**Memory:** the inflated volume is never held. The input (the mask's plaintext, which is
compressed) and the output (compressed again) are, plus one window of voxels
(:data:`WINDOW`, 4 MiB) and its mapped copy: about the mask's compressed size twice plus 8 MiB,
whatever the volume's dimensions.
"""

from __future__ import annotations

import struct
import sys
import zlib
from array import array
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from ..labelmap import (
    Datatype,
    Geometry,
    LabelmapError,
    header_limit,
    nifti_header,
    read_header,
)

__all__ = ["WINDOW", "Restricted", "restrict"]

WINDOW = 4 << 20
"""Inflated bytes mapped at once."""
_HEAD = 352
_GZIP_HEAD = b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff"


@dataclass(frozen=True)
class Restricted:
    data: bytes
    """The gzipped NIfTI-1 image."""
    geometry: Geometry
    datatype: Datatype
    values: frozenset[int]
    """The non-zero values left in the voxels."""


class _Inflater:
    """A gzip stream inflated in windows, never past the size its header declares."""

    def __init__(self, data: bytes, limit: int | None = None) -> None:
        self._z = zlib.decompressobj(wbits=16 + zlib.MAX_WBITS)
        self._pending = data
        self._buffer = b""
        self.limit = limit
        self.inflated = 0

    def read(self, count: int) -> bytes:
        while len(self._buffer) < count and (self._pending or not self._z.eof):
            try:
                if self._pending:
                    out = self._z.decompress(self._pending, WINDOW)
                    self._pending = self._z.unconsumed_tail
                else:
                    out = self._z.flush()
                    if not out:
                        break
            except zlib.error as error:
                raise LabelmapError("format", f"not gzip: {error}") from None
            self.inflated += len(out)
            if self.limit is not None and self.inflated > self.limit:
                raise LabelmapError("format", "the mask inflates past what it declares")
            self._buffer += out
            if not out and not self._pending:
                break
        taken, self._buffer = self._buffer[:count], self._buffer[count:]
        return taken


_BIG_HOST = sys.byteorder == "big"


def _words(data: bytes, endian: str) -> array[int]:
    """uint16 voxels in ``endian`` byte order as native integers."""
    values = array("H", data)
    if (endian == ">") != _BIG_HOST:
        values.byteswap()
    return values


Mapper = Callable[[bytes], tuple[bytes, set[int]]]


def _mapper(datatype: Datatype, endian: str, keep: frozenset[int]) -> Mapper:
    """Maps a window of voxels to little-endian voxels with every value outside ``keep`` 0, and
    the values left in it."""
    if datatype == "uint8":
        table = bytes(v if v in keep else 0 for v in range(256))

        def bytewise(chunk: bytes) -> tuple[bytes, set[int]]:
            mapped = chunk.translate(table)
            return mapped, set(mapped)

        return bytewise
    try:
        import numpy  # optional: much faster for uint16 masks

        lookup = numpy.zeros(65536, dtype="<u2")
        for value in keep:
            lookup[value] = value
        source = numpy.dtype(f"{endian}u2")

        def with_numpy(chunk: bytes) -> tuple[bytes, set[int]]:
            mapped = lookup[numpy.frombuffer(chunk, dtype=source)]
            return mapped.tobytes(), {int(v) for v in numpy.unique(mapped)}

        return with_numpy
    except ImportError:
        table16 = [v if v in keep else 0 for v in range(65536)]

        def plain(chunk: bytes) -> tuple[bytes, set[int]]:
            mapped = array("H", map(table16.__getitem__, _words(chunk, endian)))
            values = set(mapped)
            if _BIG_HOST:
                mapped.byteswap()
            return mapped.tobytes(), values

        return plain


def restrict(data: bytes, keep: Iterable[int], geometry: Geometry | None = None) -> Restricted:
    """``data`` (a ``nifti+gzip`` labelmap) with only the voxel values in ``keep``, on
    ``geometry`` (the series'; the file must lie on it within §6's tolerances) or, without one, on
    the file's own geometry. The output header is canonical (sform and qform the geometry's RAS
    affine), voxels little-endian."""
    if data[:2] != b"\x1f\x8b":
        raise LabelmapError("format", "a labelmap asset is gzipped")
    inflater = _Inflater(data)
    head = inflater.read(_HEAD)
    if len(head) < 348:
        raise LabelmapError("format", "too short for a NIfTI-1 header")
    inflater.limit = header_limit(head, geometry)
    header = read_header(head)
    if geometry is not None and not geometry.same_as(header.geometry):
        raise LabelmapError("geometry", "the labelmap does not lie on its series' geometry")
    target = geometry or header.geometry
    if header.offset > _HEAD:
        inflater.read(header.offset - _HEAD)
    elif header.offset < _HEAD:
        raise LabelmapError("format", "the voxels start inside the header")
    kept = frozenset(v for v in keep if v > 0)
    mapper = _mapper(header.datatype, header.endian, kept)
    width = header.width
    window = WINDOW - WINDOW % width
    remaining = target.voxels * width
    # Raw deflate in a gzip member written here (mtime 0, OS 255, as ``gzip.compress(mtime=0)``),
    # so the bytes do not depend on the platform's zlib: a resumed export writes them again.
    out = zlib.compressobj(6, zlib.DEFLATED, -zlib.MAX_WBITS)
    first = nifti_header(target, header.datatype)
    crc = zlib.crc32(first)
    size = len(first)
    pieces = [_GZIP_HEAD, out.compress(first)]
    present: set[int] = set()
    while remaining > 0:
        chunk = inflater.read(min(window, remaining))
        if len(chunk) != min(window, remaining):
            raise LabelmapError("format", "the file holds fewer voxels than its dimensions")
        mapped, values = mapper(chunk)
        present |= values
        crc = zlib.crc32(mapped, crc)
        size += len(mapped)
        pieces.append(out.compress(mapped))
        remaining -= len(chunk)
    pieces.append(out.flush())
    pieces.append(struct.pack("<II", crc, size & 0xFFFFFFFF))
    present.discard(0)
    return Restricted(b"".join(pieces), target, header.datatype, frozenset(present))
