"""A streaming ZIP64 writer: entries go out as they are written, never seeking back.

Every entry has a data descriptor (general purpose bit 3) and ZIP64 fields, so sizes need not be
known in advance and nothing is limited to 4 GiB; names are UTF-8 (bit 11). Originals are stored,
generated files deflated. The output is a pure function of the entries and the timestamp: the
same entries give the same bytes, which lets a worker check a part it wrote under an earlier
lease without reading it back (``export.worker``).

The central directory is held in memory until :meth:`ZipStream.finish`, about 110 bytes plus the
name per entry, so callers bound it by limiting entries per archive.
"""

from __future__ import annotations

import hashlib
import struct
import zlib
from collections.abc import Callable
from datetime import datetime

__all__ = ["Entry", "ZipError", "ZipStream"]

_LOCAL = 0x04034B50
_DESCRIPTOR = 0x08074B50
_CENTRAL = 0x02014B50
_END64 = 0x06064B50
_LOCATOR = 0x07064B50
_END = 0x06054B50
_ZIP64_EXTRA = 0x0001
_VERSION = 45
"""4.5: ZIP64."""
_MADE_BY = (3 << 8) | _VERSION
"""Unix, so the external attributes carry file modes."""
_FLAGS = 0x0008 | 0x0800
"""Data descriptor, UTF-8 names."""
_STORED = 0
_DEFLATED = 8
_FILE_MODE = (0o100644 << 16) & 0xFFFFFFFF
_MAX32 = 0xFFFFFFFF
_MAX16 = 0xFFFF
_MAX_NAME = 0xFFFF


class ZipError(Exception):
    """A name or an order of calls the archive cannot hold."""


def _dos(when: datetime) -> tuple[int, int]:
    year = min(max(when.year, 1980), 2107)
    time = (when.hour << 11) | (when.minute << 5) | (when.second // 2)
    date = ((year - 1980) << 9) | (when.month << 5) | when.day
    return time, date


def check_name(name: str) -> bytes:
    """An entry name: relative, ``/``-separated, no empty, ``.`` or ``..`` segment."""
    if not name or name.startswith("/") or "\\" in name or "\0" in name:
        raise ZipError(f"not a relative archive path: {name!r}")
    if any(part in ("", ".", "..") for part in name.split("/")):
        raise ZipError(f"not a relative archive path: {name!r}")
    encoded = name.encode("utf-8")
    if len(encoded) > _MAX_NAME:
        raise ZipError("an archive path is at most 65,535 bytes")
    return encoded


class Entry:
    """One file being written; :meth:`write` its bytes, then :meth:`close` it."""

    def __init__(self, stream: ZipStream, name: bytes, compress: bool, offset: int) -> None:
        self._stream = stream
        self._name = name
        self._method = _DEFLATED if compress else _STORED
        self._offset = offset
        self._crc = 0
        self._size = 0
        self._written = 0
        self._sha256 = hashlib.sha256()
        self._deflate = zlib.compressobj(6, zlib.DEFLATED, -15) if compress else None
        self.closed = False

    def write(self, data: bytes | bytearray | memoryview) -> None:
        if self.closed:
            raise ZipError("the entry is closed")
        if not data:
            return
        self._crc = zlib.crc32(data, self._crc)
        self._size += len(data)
        self._sha256.update(data)
        out = self._deflate.compress(data) if self._deflate is not None else bytes(data)
        if out:
            self._written += len(out)
            self._stream._emit(out)

    def close(self) -> tuple[int, str]:
        """Ends the entry; returns its size and SHA-256 (hex), of the bytes written to it."""
        if self.closed:
            raise ZipError("the entry is closed")
        if self._deflate is not None:
            tail = self._deflate.flush()
            self._written += len(tail)
            self._stream._emit(tail)
        self.closed = True
        self._stream._emit(struct.pack("<IIQQ", _DESCRIPTOR, self._crc, self._written, self._size))
        self._stream._closed(
            struct.pack(
                "<IHHHHHHIIIHHHHHII",
                _CENTRAL,
                _MADE_BY,
                _VERSION,
                _FLAGS,
                self._method,
                self._stream.time,
                self._stream.date,
                self._crc,
                _MAX32,
                _MAX32,
                len(self._name),
                28,
                0,
                0,
                0,
                _FILE_MODE,
                _MAX32,
            )
            + self._name
            + struct.pack("<HHQQQ", _ZIP64_EXTRA, 24, self._size, self._written, self._offset)
        )
        return self._size, self._sha256.hexdigest()


class ZipStream:
    """Writes a zip archive through ``out``, a callable that takes each block of bytes in order.

    ``when`` is every entry's modification time (a fixed one keeps the output reproducible)."""

    def __init__(self, out: Callable[[bytes], object], *, when: datetime) -> None:
        self._out = out
        self.offset = 0
        """Bytes written so far."""
        self.time, self.date = _dos(when)
        self._central: list[bytes] = []
        self._open: Entry | None = None
        self.finished = False

    @property
    def entries(self) -> int:
        return len(self._central)

    def _emit(self, data: bytes) -> None:
        self._out(data)
        self.offset += len(data)

    def _closed(self, central: bytes) -> None:
        self._central.append(central)
        self._open = None

    def open(self, name: str, *, compress: bool = False) -> Entry:
        """Starts the entry ``name``: stored, or deflated with ``compress``."""
        if self.finished:
            raise ZipError("the archive is finished")
        if self._open is not None:
            raise ZipError("close the open entry first")
        encoded = check_name(name)
        entry = Entry(self, encoded, compress, self.offset)
        self._emit(
            struct.pack(
                "<IHHHHHIIIHH",
                _LOCAL,
                _VERSION,
                _FLAGS,
                _DEFLATED if compress else _STORED,
                self.time,
                self.date,
                0,
                _MAX32,
                _MAX32,
                len(encoded),
                20,
            )
            + encoded
            # ZIP64 sizes in the local header are zero: the data descriptor carries them.
            + struct.pack("<HHQQ", _ZIP64_EXTRA, 16, 0, 0)
        )
        self._open = entry
        return entry

    def add(self, name: str, data: bytes, *, compress: bool = True) -> tuple[int, str]:
        """A whole entry at once; returns its size and SHA-256."""
        entry = self.open(name, compress=compress)
        entry.write(data)
        return entry.close()

    def finish(self) -> None:
        """Writes the central directory and the ZIP64 end records."""
        if self._open is not None:
            raise ZipError("close the open entry first")
        if self.finished:
            raise ZipError("the archive is finished")
        start = self.offset
        for record in self._central:
            self._emit(record)
        size = self.offset - start
        count = len(self._central)
        self._central = []
        end64 = self.offset
        self._emit(
            struct.pack(
                "<IQHHIIQQQQ", _END64, 44, _MADE_BY, _VERSION, 0, 0, count, count, size, start
            )
        )
        self._emit(struct.pack("<IIQI", _LOCATOR, 0, end64, 1))
        self._emit(struct.pack("<IHHHHIIH", _END, 0, 0, _MAX16, _MAX16, _MAX32, _MAX32, 0))
        self.finished = True
