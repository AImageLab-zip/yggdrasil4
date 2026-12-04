"""The exporter plugin API (``specs/export/native-v1.md`` §11): formats beyond the native
layout, written by Python classes the export worker finds through the entry point group
``yggdrasil.exporters``.

An exporter declares the format IDs it writes (:attr:`Exporter.formats`). When an export's
parameters name one of them, the worker makes one instance for that export and calls it in three
moments:

1. **Planning** (in input order: patients, studies, series, annotations, assets): :meth:`entity`,
   :meth:`annotation` and :meth:`asset` see every exported object, opened and verified. An
   exporter keeps what it needs (memory is its own business: keep IDs and small facts, not
   payloads of a million annotations). :meth:`asset` answers whether the exporter will read that
   asset's plaintext later.
2. **Writing**, once every other file of the export is written and before the dataset card and
   the export manifest: :meth:`write` reads the assets it asked for (:meth:`ExportView.read`,
   decrypted again from storage, never from disk) and adds its files with :class:`Output`.
3. The files land in part 1, under a folder named after one of the exporter's formats
   (``<format>/…``), listed in the export manifest with role ``exporter``.

The worker's built-in standard formats (DICOM SEG and SR, nnU-Net, MONAI, BIDS, COCO, Hugging
Face; :mod:`.standard`) are exporters registered through the same entry point group as any
third-party plugin. A plugin's formats must also be listed in the descriptor the worker is
registered with (``ygg-export-worker descriptor --plugins`` prints one that lists every
installed exporter's): the admin's signature covers what the worker may write.

Exporters run inside the worker's trust boundary: they see decrypted data. Install only
exporters you trust, as you would any code that runs with the worker's keys.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Awaitable, Callable, Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from importlib.metadata import entry_points
from typing import TYPE_CHECKING, Any, ClassVar, TypeVar

from ..labelmap import Geometry
from .native import Names, Parameters

if TYPE_CHECKING:
    from .tables import Table

__all__ = [
    "ENTRY_POINTS",
    "RESERVED",
    "AnnotationInfo",
    "AssetInfo",
    "EntityInfo",
    "ExportView",
    "Exporter",
    "ExporterError",
    "Output",
    "discover",
]

ENTRY_POINTS = "yggdrasil.exporters"
"""The entry point group exporters register in (``[project.entry-points."yggdrasil.exporters"]``
``name = "package.module:Class"``)."""

RESERVED = frozenset(
    {"ygg-native", "tables-csv", "tables-jsonl", "tables-parquet", "nifti-labelmaps"}
)
"""The worker's own formats (native-v1 §1, §7, §8), which no exporter may claim."""

T = TypeVar("T")


class ExporterError(Exception):
    """The export cannot be packaged in this format: the export fails with this message."""


@dataclass(frozen=True)
class EntityInfo:
    """A patient, study or series of the export, with its decrypted metadata."""

    kind: str
    id: str
    parent: str | None
    meta: Mapping[str, Any]
    modality: str | None = None
    """A series' modality plugin (``ygg.volume@1``)."""
    site: str | None = None
    """The site ID, plaintext on the server."""


@dataclass(frozen=True)
class AssetInfo:
    """An asset of the export: an original (``derived`` false) or a file annotations reference
    (a mask, an attachment)."""

    id: str
    parent: str
    """Its series (or, for an attachment, the study or patient it is filed under)."""
    meta: Mapping[str, Any] | None
    size: int
    """Ciphertext bytes, a bound on the plaintext's."""
    path: str
    """Where the native layout put it, relative to the archive's root."""
    derived: bool

    @property
    def format(self) -> str | None:
        return None if self.meta is None else str(self.meta.get("format"))


@dataclass(frozen=True)
class AnnotationInfo:
    """An exported annotation: its envelope and verified payload (``body`` and ``selector``), a
    labelmap's segments already restricted to the selected labels."""

    envelope: Mapping[str, Any]
    payload: Mapping[str, Any]
    reader: str
    """A folder name for whose answer it is: ``user-<id>``, ``processor-<id>``,
    ``dataset-<name>`` (an imported annotation) or ``consensus``; a reader's second reading of
    a hidden repeat item is ``user-<id>-reading-2``."""

    @property
    def id(self) -> str:
        return str(self.envelope["id"])

    @property
    def task(self) -> str:
        """The task ID, without its manifest version."""
        return str(self.envelope["task"]).partition("@")[0]

    @property
    def type(self) -> str:
        return str(self.envelope["type"])

    @property
    def family(self) -> str:
        """The type ID without its version (``ygg.geometry.box``)."""
        return self.type.partition("@")[0]

    @property
    def target(self) -> tuple[str, str]:
        target = self.envelope["target"]
        return str(target["kind"]), str(target["id"])

    @property
    def status(self) -> str:
        return str(self.envelope["status"])

    @property
    def body(self) -> Mapping[str, Any]:
        body = self.payload.get("body")
        return body if isinstance(body, Mapping) else {}

    @property
    def selector(self) -> Mapping[str, Any] | None:
        selector = self.payload.get("selector")
        return selector if isinstance(selector, Mapping) else None


class ExportView:
    """What an exporter may ask of the export being packaged. The worker implements it; an
    exporter only calls it."""

    export_id: str
    created: datetime
    """The export's creation time (from its UUIDv7): use it for every time stamp, so that the
    same inputs give the same bytes."""
    project: Mapping[str, str]
    """``id``, ``slug`` and ``title``."""
    params: Parameters
    names: Names
    """Folder names of the native layout (``names.folder(entity_id)``)."""
    generator: Mapping[str, str]
    """The worker descriptor's ``id`` and ``version`` and the registration (``worker``)."""

    def geometry(self, series_id: str) -> Geometry | None:
        """A series' canonical volume geometry, from its metadata."""
        raise NotImplementedError

    def task(self, task_id: str) -> Mapping[str, Any]:
        """A task's definition in the latest manifest version its exported annotations name
        (else the latest manifest), or an empty mapping. Available in :meth:`Exporter.write`."""
        raise NotImplementedError

    def terms(self, task_id: str, key: str = "labels") -> list[dict[str, Any]]:
        """A task's ``labels``, ``options``, ``scale`` or ``terms``: each ``id``, ``name`` (the
        opened text, else the ID), and ``code`` and ``guideline`` when set."""
        raise NotImplementedError

    def text(self, value: Any) -> str | None:
        """A manifest text: a plain string, or an encrypted one the admin's client opened."""
        return self.params.text(value)

    def selected_labels(self, task_id: str) -> set[str] | None:
        """The labels the admin selected of a task, or None for all."""
        return self.params.labels_of(task_id)

    def card(self) -> dict[str, Any]:
        """The dataset card (``dataset-card.json``) as the export writes it."""
        raise NotImplementedError

    def tables(self) -> list[Table]:
        """The task tables and the clinical form's (native-v1 §7), for exporters that declare
        :attr:`Exporter.tables`."""
        raise NotImplementedError

    async def read(self, asset_id: str) -> bytes:
        """An asset's whole plaintext, decrypted from storage again; only assets :meth:`Exporter.
        asset` asked for. Memory is the plaintext's size: read one at a time."""
        raise NotImplementedError

    async def head(self, asset_id: str, limit: int) -> bytes:
        """At most the first ``limit`` bytes of an asset's plaintext (a DICOM header), reading
        no more ciphertext than that needs."""
        raise NotImplementedError

    async def run(self, function: Callable[..., T], *args: Any) -> T:
        """Runs CPU-bound work in a thread, so that the export's heartbeats go on; stops with
        the export when it is cancelled or its lease lost."""
        result = await asyncio.to_thread(function, *args)
        self.check()
        return result

    def check(self) -> None:
        """Raises when the export must stop (cancelled, lease lost); call it in long loops."""
        raise NotImplementedError

    def uid(self, *parts: str) -> str:
        """A DICOM UID (``2.25.<integer>``, PS3.5 B.2) that is a function of the export and
        ``parts`` only, so that resumed or repeated writing gives the same UIDs."""
        name = "\0".join((self.export_id, *parts))
        return f"2.25.{uuid.uuid5(uuid.NAMESPACE_OID, name).int}"


class Output:
    """Where an exporter adds its files: under ``<format>/`` for one of its formats."""

    def __init__(
        self,
        formats: Iterable[str],
        add: Callable[[str, bytes, bool], Awaitable[None]],
        stream: Callable[[str, Iterable[bytes], bool], Awaitable[None]],
    ) -> None:
        self._prefixes = tuple(f"{f}/" for f in formats)
        self._add = add
        self._stream = stream
        self._paths: set[str] = set()

    def check(self, path: str) -> str:
        if not path.startswith(self._prefixes):
            raise ExporterError(f"{path}: an exporter writes under its formats' folders only")
        segments = path.split("/")
        if any(s in ("", ".", "..") or "\\" in s or "\0" in s for s in segments):
            raise ExporterError(f"{path}: not a relative path of plain segments")
        if path in self._paths:
            raise ExporterError(f"{path}: written twice")
        self._paths.add(path)
        return path

    async def add(self, path: str, data: bytes, *, compress: bool = True) -> None:
        """Adds a file (deflated unless ``compress`` is false: already compressed data)."""
        await self._add(self.check(path), data, compress)

    async def stream(self, path: str, chunks: Iterable[bytes], *, compress: bool = True) -> None:
        """Adds a file written piece by piece (a large table): the archive is uploaded as the
        pieces come, so memory holds none of the file."""
        await self._stream(self.check(path), chunks, compress)


class Exporter:
    """Base class of exporter plugins. Subclasses set :attr:`formats` and override the hooks
    they need; one instance packages one export."""

    formats: ClassVar[tuple[str, ...]] = ()
    """The format IDs this exporter writes (common ``localId``s, such as ``dicom-seg``)."""
    tables: ClassVar[bool] = False
    """Whether :meth:`write` reads :meth:`ExportView.tables`: the worker then spools the
    annotations' rows even when no table format was asked for."""

    def __init__(self, formats: frozenset[str]) -> None:
        self.selected = formats
        """The formats of this exporter the export asks for."""

    @classmethod
    def missing(cls) -> str | None:
        """What to install when this exporter's dependencies are missing (the export then
        fails with this message), else None."""
        return None

    def entity(self, view: ExportView, entity: EntityInfo) -> None:
        """A patient, study or series of the export."""

    def annotation(self, view: ExportView, annotation: AnnotationInfo) -> None:
        """An annotation of the export."""

    def asset(self, view: ExportView, asset: AssetInfo) -> bool:
        """An asset of the export; True to :meth:`ExportView.read` it in :meth:`write`."""
        return False

    async def write(self, view: ExportView, out: Output) -> None:
        """Writes this exporter's files."""


def discover() -> dict[str, type[Exporter]]:
    """Every installed exporter, by format ID. A plugin that does not load, or claims a format
    another plugin or the worker itself writes, raises: the worker refuses to start rather than
    write an export with the wrong code."""
    found: dict[str, type[Exporter]] = {}
    for point in sorted(entry_points(group=ENTRY_POINTS), key=lambda p: p.name):
        loaded = point.load()
        if not (isinstance(loaded, type) and issubclass(loaded, Exporter)):
            raise TypeError(f"exporter {point.name} ({point.value}) is not an Exporter class")
        for fmt in loaded.formats:
            if fmt in RESERVED:
                raise ValueError(f"exporter {point.name} claims the worker's format {fmt}")
            if fmt in found and found[fmt] is not loaded:
                raise ValueError(f"two exporters write {fmt}: {found[fmt]!r} and {loaded!r}")
            found[fmt] = loaded
    return found
