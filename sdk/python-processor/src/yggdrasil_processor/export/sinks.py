"""Where an archive part's bytes go as the zip stream produces them.

A sink takes bytes synchronously (:meth:`Sink.feed`, the zip writer's output) and moves them on
when the worker awaits :meth:`Sink.pump`, which is also where backpressure happens: the worker
pumps after every block it writes, so a sink holds at most one chunk being filled plus the
chunks in flight.

- :class:`HostSink` cuts the stream into chunks, asks for a URL bound to each chunk's length and
  SHA-256 and uploads it, at most ``in_flight`` chunks at a time (the export API's ``parts``).
  Nothing touches the disk.
- :class:`DirectorySink` writes the part into a file (the ``worker`` destination).
- :class:`HashSink` only measures: a part an earlier lease stored is written again to recover its
  files' sizes and digests for the export manifest, and to check that it comes out identical.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import os
from pathlib import Path
from typing import Any

import httpx2

from ..client import ApiError, Storage
from .api import ExportApi

__all__ = ["DirectorySink", "HashSink", "HostSink", "Sink"]

log = logging.getLogger("yggdrasil_processor")


class Sink:
    """Counts and hashes everything fed; subclasses move the bytes on."""

    def __init__(self) -> None:
        self.size = 0
        self._sha256 = hashlib.sha256()

    def feed(self, data: bytes) -> None:
        self.size += len(data)
        self._sha256.update(data)

    @property
    def sha256(self) -> str:
        return self._sha256.hexdigest()

    async def pump(self) -> None:
        """Moves the bytes fed so far on, waiting while too many are in flight."""

    async def close(self) -> tuple[int, str]:
        """Ends the part; returns its size and SHA-256 (hex)."""
        return self.size, self.sha256

    async def abort(self) -> None:
        """Drops what was written of the part."""


class HashSink(Sink):
    """Measures a part without keeping or sending it."""


class HostSink(Sink):
    """Uploads a part to the host's export storage as a multipart upload of fixed-size chunks
    (all but the last exactly ``chunk_size``), each through a URL bound to its length and
    SHA-256, at most ``in_flight`` chunks buffered at once, the one being filled included."""

    def __init__(
        self,
        api: ExportApi,
        storage: Storage,
        *,
        export: str,
        lease: str,
        part: int,
        chunk_size: int,
        in_flight: int = 4,
    ) -> None:
        super().__init__()
        self.api = api
        self.storage = storage
        self.export = export
        self.lease = lease
        self.part = part
        self.chunk_size = chunk_size
        self._buffer = bytearray()
        self._next = 1
        self._chunks: dict[int, str] = {}
        self._slots = asyncio.Semaphore(max(1, in_flight - 1))
        self._tasks: set[asyncio.Task[None]] = set()
        self.started = False
        self.completed = False

    def feed(self, data: bytes) -> None:
        super().feed(data)
        self._buffer += data

    def _raise_failures(self) -> None:
        for task in list(self._tasks):
            if task.done():
                self._tasks.discard(task)
                error = task.exception()
                if error is not None:
                    raise error

    async def _upload(self, number: int, chunk: bytes) -> None:
        try:
            digest = hashlib.sha256(chunk).hexdigest()
            slot = await self.api.part_url(
                self.export, self.lease, self.part, number, len(chunk), digest
            )
            await self.storage.put(slot["url"], chunk, slot.get("headers") or {})
            self._chunks[number] = digest
        finally:
            self._slots.release()

    async def _send(self, chunk: bytes) -> None:
        await self._slots.acquire()
        self._raise_failures()
        self.started = True
        number = self._next
        if number > 10_000:
            self._slots.release()
            raise ValueError(f"part {self.part} needs more than 10,000 chunks")
        self._next += 1
        task = asyncio.ensure_future(self._upload(number, chunk))
        self._tasks.add(task)

    async def pump(self) -> None:
        self._raise_failures()
        while len(self._buffer) >= self.chunk_size:
            chunk = bytes(self._buffer[: self.chunk_size])
            del self._buffer[: self.chunk_size]
            await self._send(chunk)

    async def close(self) -> tuple[int, str]:
        await self.pump()
        if self._buffer or self._next == 1:
            chunk = bytes(self._buffer)
            self._buffer = bytearray()
            await self._send(chunk)
        tasks = list(self._tasks)
        self._tasks.clear()
        results = await asyncio.gather(*tasks, return_exceptions=True)
        for result in results:
            if isinstance(result, BaseException):
                raise result
        chunks = [{"chunk": n, "sha256": self._chunks[n]} for n in sorted(self._chunks)]
        await self.api.complete_part(
            self.export, self.lease, self.part, self.size, self.sha256, chunks
        )
        self.completed = True
        return self.size, self.sha256

    async def abort(self) -> None:
        if self.completed:
            return
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks.clear()
        self._buffer = bytearray()
        if self.started:
            with contextlib.suppress(ApiError, httpx2.TransportError):
                await self.api.abort_part(self.export, self.lease, self.part)


class DirectorySink(Sink):
    """Writes a part into ``path`` (through ``<path>.partial``, renamed once complete).

    The part is plaintext, so whatever the process's umask, the export's folder is 0700 and the
    part 0600: readable by the worker's user only (review finding R1-I1). The output folder
    itself is the operator's, and left as it is.
    """

    _FLUSH = 8 << 20

    def __init__(self, path: Path) -> None:
        super().__init__()
        self.path = path
        self._partial = path.with_name(path.name + ".partial")
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.parent.chmod(0o700)
        fd = os.open(self._partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.fchmod(fd, 0o600)
            self._file: Any = os.fdopen(fd, "wb")
        except BaseException:
            os.close(fd)
            raise
        self._buffer = bytearray()

    def feed(self, data: bytes) -> None:
        super().feed(data)
        self._buffer += data

    async def pump(self) -> None:
        if len(self._buffer) >= self._FLUSH:
            await self._flush()

    async def _flush(self) -> None:
        data, self._buffer = bytes(self._buffer), bytearray()
        await asyncio.to_thread(self._file.write, data)

    async def close(self) -> tuple[int, str]:
        await self._flush()

        def finish() -> None:
            self._file.flush()
            os.fsync(self._file.fileno())
            self._file.close()
            os.replace(self._partial, self.path)

        await asyncio.to_thread(finish)
        return self.size, self.sha256

    async def abort(self) -> None:
        self._buffer = bytearray()
        with contextlib.suppress(OSError):
            self._file.close()
        self._partial.unlink(missing_ok=True)
