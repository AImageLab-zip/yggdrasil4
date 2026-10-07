"""The export worker's loop (specs/export/api-v1.md, ``specs/export/native-v1.md``): claim an
export, verify and plan it, stream every granted object into numbered zip parts, complete it.

**Trust** is the processor runner's (:meth:`Runner.refresh`): the signed log is replayed against
the project's root, and the worker's own record must name entry ``export``, its keys, ``per-job``
and the SHA-256 of the descriptor it runs with. Every key is a grant bound to that root.

**Planning** reads every input page by kind (patients, studies, series, annotations, assets),
opens every grant and every metadata or payload object, and assigns the objects to archive parts
in that order: a part ends before the object that would take it past the lease's
``partMaxBytes`` (asset ciphertext) or ``partMaxEntries`` (zip entries). The assignment is a pure
function of the ordered inputs and the limits, and is kept as one boundary per part, so a grant
that does not open fails the export before anything is uploaded, and memory does not grow with
the assets.

**Writing.** Part 1 holds the export manifest, which lists every file of every part with its
SHA-256, so it is written last: parts 2 to n in order, then part 1. Each asset's ciphertext is
read in Range windows of ``window_bytes``, decrypted chunk by chunk (:class:`AssetDecryptor`) into
a stored zip entry, and the zip stream goes to a sink: chunk uploads bound to their length and
SHA-256 for ``host`` (nothing on disk), a file under ``--output-dir`` for ``worker``. A part an
earlier lease stored (the lease lists it) is written again into a hash-only sink, which recovers
its files' digests for the manifest and checks that it comes out byte for byte the same.

**Heartbeats** go out every ``heartbeatSeconds`` with the progress. ``cancelled`` aborts the open
upload and stops; a lost lease drops the export without failing it (the server requeues it); any
other error fails it with details sealed to the epoch and signed by the worker.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import json
import logging
import math
import shutil
import socket
import time
import uuid
import zlib
from collections import Counter
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx2

from ..client import ApiError, Backoff, Storage, retrying
from ..crypto import (
    AssetDecryptor,
    AssetHeader,
    BoundContext,
    Ygg1Error,
    open_bound_object,
    open_key,
    uuid7,
)
from ..keys import ProcessorKeys
from ..runner import Runner
from ..trust import TrustError
from . import native
from .api import ExportApi
from .native import Names, Parameters, dumps
from .sinks import DirectorySink, HashSink, HostSink, Sink
from .zipstream import ZipStream

__all__ = ["DESCRIPTOR", "ExportFailure", "ExportWorker", "WorkerSettings"]

log = logging.getLogger("yggdrasil_processor")

DESCRIPTOR = Path(__file__).with_name("export-worker.json")
"""The descriptor this worker ships with; register it with its exact bytes."""

PHASES = ("patient", "study", "series", "annotation", "asset")
_MIB = 1 << 20
_MIN_CHUNK = 5 * _MIB
_MAX_CHUNK = 5 << 30
_MAX_PARTS = 9999
_MAX_CHUNKS = 9000
"""Chunks planned per part, below S3's 10,000 to leave room for what the estimate misses."""
_PAGE = 1000


class ExportFailure(Exception):
    """The export cannot be packaged: it fails, with this message in its sealed details."""


class StopExport(Exception):
    """The export must stop without failing: it was cancelled or its lease was lost."""


@dataclass(frozen=True)
class WorkerSettings:
    output_dir: Path | None = None
    """Where ``worker``-destination archives go; without it such exports fail."""
    chunk_bytes: int = 64 * _MIB
    """Multipart chunk size (at least 5 MiB); larger when a part needs it to stay under 10,000."""
    in_flight: int = 4
    """Chunks buffered at once, the one being filled included."""
    window_bytes: int = 8 * _MIB
    """Ciphertext read per Range request."""
    part_max_bytes: int = 50 << 30
    """Used when a lease names no limits (the reference server always does)."""
    part_max_entries: int = 100_000
    purge_seconds: float = 300.0
    """How often the worker looks for archives of its own to delete (``worker`` destination)."""


@dataclass
class Boundary:
    phase: int
    after: str | None
    """The object before the part's first one in its phase (the inputs' ``after``)."""
    first: str


@dataclass
class PartPlan:
    number: int
    start: Boundary | None
    entries: int = 0
    bytes: int = 0


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _unb64(value: str) -> bytes:
    return base64.b64decode(value)


def _object_id(obj: dict[str, Any]) -> str:
    if obj["kind"] == "annotation":
        return str(obj["envelope"]["id"])
    return str(obj["id"])


def _canonical_uuid(value: Any) -> bool:
    try:
        return isinstance(value, str) and str(uuid.UUID(value)) == value
    except ValueError:
        return False


def _iso(when: datetime) -> str:
    return when.isoformat(timespec="milliseconds").replace("+00:00", "Z")


class _Records:
    """The export manifest's file list, kept deflated in memory as JSON lines."""

    def __init__(self) -> None:
        self._z = zlib.compressobj(6)
        self._blocks: list[bytes] = []
        self.count = 0

    def add(self, path: str, part: int, size: int, sha256: str, role: str) -> None:
        line = json.dumps(
            {"path": path, "part": part, "size": size, "sha256": sha256, "role": role},
            ensure_ascii=False,
            separators=(",", ":"),
        )
        self._blocks.append(self._z.compress(line.encode("utf-8") + b"\n"))
        self.count += 1

    def lines(self) -> Iterator[bytes]:
        self._blocks.append(self._z.flush())
        inflate = zlib.decompressobj()
        rest = b""
        for block in self._blocks:
            rest += inflate.decompress(block)
            *complete, rest = rest.split(b"\n")
            yield from complete
        rest += inflate.flush()
        if rest:
            yield rest


@dataclass
class _Plan:
    params: Parameters
    names: Names
    parts: list[PartPlan] = field(default_factory=list)
    counts: Counter[str] = field(default_factory=Counter)
    modalities: Counter[str] = field(default_factory=Counter)
    receipts: Counter[str] = field(default_factory=Counter)
    risk_flags: Counter[str] = field(default_factory=Counter)
    derived: dict[str, str | None] = field(default_factory=dict)
    """Assets annotations reference, with the encoding their body names."""
    targeted_assets: set[str] = field(default_factory=set)
    asset_paths: dict[str, str] = field(default_factory=dict)
    """Archive paths of assets that annotations target or reference."""
    annotation_tasks: dict[str, str] = field(default_factory=dict)
    task_counts: Counter[str] = field(default_factory=Counter)
    task_versions: dict[str, set[int]] = field(default_factory=dict)
    statuses: Counter[str] = field(default_factory=Counter)
    manifests: dict[int, dict[str, Any]] = field(default_factory=dict)


class _Export:
    """One lease being worked on."""

    def __init__(self, worker: ExportWorker, lease: dict[str, Any]) -> None:
        self.worker = worker
        self.lease = lease
        self.stopped = asyncio.Event()
        self.reason = ""
        self.objects_done = 0
        self.bytes_done = 0
        self.open_sink: Sink | None = None
        self.created = native.uuid7_time(self.export_id)
        limits = lease.get("limits") or {}
        settings = worker.settings
        self.part_max_bytes = int(limits.get("partMaxBytes", settings.part_max_bytes))
        self.part_max_entries = int(limits.get("partMaxEntries", settings.part_max_entries))

    @property
    def export_id(self) -> str:
        return str(self.lease["export"])

    @property
    def lease_id(self) -> str:
        return str(self.lease["lease"])

    @property
    def api(self) -> ExportApi:
        return self.worker.api

    @property
    def project(self) -> str:
        return self.worker.runner.project

    # --- Stopping -----------------------------------------------------------------------------

    def stop(self, reason: str) -> None:
        if not self.stopped.is_set():
            self.reason = reason
            self.stopped.set()
            log.warning("export %s stops: %s", self.export_id, reason)

    def check(self) -> None:
        if self.stopped.is_set():
            raise StopExport(self.reason)

    def guard(self, error: ApiError) -> None:
        if error.slug == "lease-lost":
            self.stop("the lease was lost")
            raise StopExport(self.reason) from error

    def progress(self) -> dict[str, int]:
        totals = self.lease["totals"]
        return {
            "objects": min(self.objects_done, int(totals["objects"])),
            "bytes": min(self.bytes_done, int(totals["bytes"])),
        }

    async def heartbeats(self) -> None:
        interval = max(1, int(self.lease["heartbeatSeconds"]))
        while not self.stopped.is_set():
            await asyncio.sleep(interval)
            try:
                beat = await self.api.beat(self.export_id, self.lease_id, progress=self.progress())
                if beat.get("status") == "cancelled":
                    self.stop("the export was cancelled")
                    return
            except ApiError as error:
                if error.slug == "lease-lost":
                    self.stop("the lease was lost")
                    return
                log.warning("export %s: heartbeat failed: %s", self.export_id, error)
            except httpx2.TransportError as error:
                log.warning("export %s: heartbeat failed: %s", self.export_id, error)

    async def report(self) -> None:
        """A heartbeat with the progress now (after each part), besides the periodic ones."""
        try:
            beat = await self.api.beat(self.export_id, self.lease_id, progress=self.progress())
        except ApiError as error:
            self.guard(error)
            raise
        if beat.get("status") == "cancelled":
            self.stop("the export was cancelled")
            raise StopExport(self.reason)

    async def start(self) -> None:
        try:
            beat = await self.api.beat(self.export_id, self.lease_id, status="running")
        except ApiError as error:
            self.guard(error)
            raise
        if beat.get("status") == "cancelled":
            self.stop("the export was cancelled")
            raise StopExport(self.reason)

    # --- Opening ------------------------------------------------------------------------------

    def open_grant(self, object_id: str, access: dict[str, Any]) -> bytes:
        """A key the admin's client granted for this export (YGG1 1.1 §6.1), bound to the root
        of the log this worker replayed against its anchor."""
        if "grant" not in access:
            raise TrustError(f"{object_id} comes without a grant; exports are per-job")
        epoch = int(access["epoch"])
        try:
            return open_key(
                self.worker.keys.x25519_private,
                _unb64(access["grant"]),
                purpose="bound-object-key-grant",
                subject_id=object_id,
                epoch=epoch,
                root=self.worker.runner.context.state.root,
            )
        except Ygg1Error as error:
            raise TrustError(
                f"the key granted for {object_id} does not open under this project's root "
                f"({error.code})"
            ) from None

    def parameters(self) -> Parameters:
        granted = self.lease["parameters"]
        key = self.open_grant(granted["id"], {"epoch": granted["epoch"], "grant": granted["key"]})
        try:
            plaintext = open_bound_object(
                key,
                _unb64(granted["ciphertext"]),
                BoundContext.project_text("export-parameters", self.project),
                object_id=granted["id"],
            )
        except Ygg1Error as error:
            raise TrustError(f"the export's parameters do not verify ({error.code})") from None
        try:
            params = Parameters.parse(json.loads(plaintext))
        except (ValueError, native.ParameterError) as error:
            raise ExportFailure(f"invalid export parameters: {error}") from None
        unsupported = sorted(set(params.formats) - native.SUPPORTED_FORMATS)
        if unsupported:
            raise ExportFailure(f"this worker does not write {', '.join(unsupported)}")
        return params

    def meta(self, key: bytes, obj: dict[str, Any]) -> dict[str, Any] | None:
        if not obj.get("meta"):
            return None
        kind, object_id = obj["kind"], obj["id"]
        parent = obj.get("parent")
        try:
            plaintext = open_bound_object(
                key,
                _unb64(obj["meta"]),
                BoundContext.entity_meta(self.project, kind, parent),
                object_id=object_id,
                revision=int(obj.get("metaRevision", 0)),
            )
        except Ygg1Error as error:
            raise TrustError(
                f"the metadata of {kind} {object_id} does not verify under parent {parent} "
                f"({error.code})"
            ) from None
        document = json.loads(plaintext)
        if not isinstance(document, dict) or document.get("kind") != kind:
            raise TrustError(f"the metadata of {kind} {object_id} is of another kind")
        return document

    def payload(self, obj: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        envelope = obj["envelope"]
        annotation_id = str(envelope["id"])
        key = self.open_grant(annotation_id, obj["key"])
        target = envelope["target"]
        try:
            plaintext = open_bound_object(
                key,
                _unb64(obj["payload"]),
                BoundContext.annotation_payload(
                    self.project, target["kind"], target["id"], envelope["task"]
                ),
                object_id=annotation_id,
                revision=int(envelope["revision"]),
            )
        except Ygg1Error as error:
            raise TrustError(
                f"the payload of annotation {annotation_id} does not verify for its target and "
                f"task ({error.code})"
            ) from None
        payload = json.loads(plaintext)
        if not isinstance(payload, dict) or not isinstance(payload.get("body"), dict):
            raise TrustError(f"the payload of annotation {annotation_id} has no body")
        return envelope, payload

    # --- Inputs -------------------------------------------------------------------------------

    async def page(self, kind: str, after: str | None) -> dict[str, Any]:
        try:
            return await self.api.inputs(self.export_id, self.lease_id, kind, after, _PAGE)
        except ApiError as error:
            self.guard(error)
            raise

    async def objects(
        self, phase: int, after: str | None
    ) -> AsyncIterator[tuple[dict[str, Any], str | None]]:
        """The inputs of one kind after ``after``, each with the ID before it."""
        while True:
            self.check()
            page = await self.page(PHASES[phase], after)
            for obj in page["objects"]:
                if obj["kind"] != PHASES[phase]:
                    raise TrustError(f"an input page of {PHASES[phase]}s lists a {obj['kind']}")
                yield obj, after
                after = _object_id(obj)
            following = page.get("next")
            if following is None:
                return
            after = str(following)

    # --- Planning -----------------------------------------------------------------------------

    async def plan(self, params: Parameters) -> _Plan:
        plan = _Plan(params, Names(params.names))
        for phase, kind in enumerate(PHASES):
            async for obj, before in self.objects(phase, None):
                entries, size = await self.survey(plan, kind, obj)
                self.assign(plan, phase, before, _object_id(obj), entries, size)
            if kind == "series":
                plan.names.finish()
            if kind == "annotation":
                await self.load_manifests(plan)
        if not plan.parts:
            plan.parts.append(PartPlan(1, None))
        if len(plan.parts) > _MAX_PARTS:
            raise ExportFailure(f"the export needs more than {_MAX_PARTS} archive parts")
        return plan

    def assign(
        self, plan: _Plan, phase: int, before: str | None, object_id: str, entries: int, size: int
    ) -> None:
        current = plan.parts[-1] if plan.parts else None
        if current is None or (
            current.entries > 0
            and (
                current.entries + entries > self.part_max_entries
                or current.bytes + size > self.part_max_bytes
            )
        ):
            current = PartPlan(len(plan.parts) + 1, Boundary(phase, before, object_id))
            plan.parts.append(current)
        current.entries += entries
        current.bytes += size

    async def survey(self, plan: _Plan, kind: str, obj: dict[str, Any]) -> tuple[int, int]:
        """Opens an input's key and metadata (or payload) and notes what the card and the paths
        need. Returns its zip entries and its asset bytes."""
        if kind == "annotation":
            envelope, payload = self.payload(obj)
            task_id, _, version = str(envelope["task"]).partition("@")
            plan.counts["annotations"] += 1
            plan.task_counts[task_id] += 1
            plan.task_versions.setdefault(task_id, set()).add(int(version))
            plan.statuses[str(envelope["status"])] += 1
            plan.annotation_tasks[str(envelope["id"])] = task_id
            for asset, encoding in native.asset_references(payload["body"]).items():
                plan.derived.setdefault(asset, encoding)
            if envelope["target"]["kind"] == "asset":
                plan.targeted_assets.add(str(envelope["target"]["id"]))
            return 1, 0
        key = self.open_grant(str(obj["id"]), obj["key"])
        meta = self.meta(key, obj)
        if kind == "asset":
            asset_id = str(obj["id"])
            if asset_id in plan.derived:
                plan.counts["derivedAssets"] += 1
            else:
                plan.counts["assets"] += 1
            if asset_id in plan.derived or asset_id in plan.targeted_assets:
                plan.asset_paths[asset_id] = self.asset_path(plan, obj, meta)
            return 1 + (1 if meta is not None else 0), int(obj["size"])
        if meta is None:
            raise TrustError(f"{kind} {obj['id']} has no metadata")
        plan.names.add(kind, str(obj["id"]), obj.get("parent"), meta)
        plan.counts[{"patient": "patients", "study": "studies", "series": "series"}[kind]] += 1
        if kind == "series":
            plan.modalities[str(obj.get("modality") or "unknown")] += 1
            receipt = obj.get("deidReceipt")
            if isinstance(receipt, dict):
                profile = {
                    k: receipt[k]
                    for k in ("profile", "options", "tool", "standard")
                    if k in receipt
                }
                plan.receipts[json.dumps(profile, sort_keys=True)] += 1
                for flag in receipt.get("riskFlags") or []:
                    plan.risk_flags[str(flag)] += 1
        return 1, 0

    async def load_manifests(self, plan: _Plan) -> None:
        context = self.worker.runner.context
        versions = {context.manifest_version}
        for found in plan.task_versions.values():
            versions |= found
        for version in sorted(versions):
            if version == context.manifest_version:
                plan.manifests[version] = context.manifest
                continue
            try:
                answer = await self.api.manifest_version(self.export_id, self.lease_id, version)
            except ApiError as error:
                self.guard(error)
                raise
            if int(answer.get("version", -1)) != version or not isinstance(
                answer.get("document"), dict
            ):
                raise TrustError(f"the server answered another manifest than version {version}")
            plan.manifests[version] = answer["document"]

    def asset_path(self, plan: _Plan, obj: dict[str, Any], meta: dict[str, Any] | None) -> str:
        asset_id = str(obj["id"])
        if asset_id in plan.derived:
            return (
                f"annotations/assets/{asset_id}{native.asset_suffix(meta, plan.derived[asset_id])}"
            )
        return f"{plan.names.folder(str(obj['parent']))}/{asset_id}{native.asset_suffix(meta)}"

    # --- Writing ------------------------------------------------------------------------------

    def chunk_size(self, plan: _Plan, part: PartPlan) -> int:
        estimate = part.bytes + part.entries * 4096
        if part.number == 1:
            estimate += sum(plan.counts.values()) * 1024 + 16 * _MIB
        wanted = max(self.worker.settings.chunk_bytes, math.ceil(estimate / _MAX_CHUNKS))
        wanted = math.ceil(wanted / _MIB) * _MIB
        return min(max(wanted, _MIN_CHUNK), _MAX_CHUNK)

    def sink(self, plan: _Plan, part: PartPlan, kept: dict[str, Any] | None) -> Sink:
        if kept is not None:
            return HashSink()
        destination = self.lease["destination"]
        if destination == "worker":
            output = self.worker.settings.output_dir
            if output is None:
                raise ExportFailure("this worker keeps no archives (start it with --output-dir)")
            return DirectorySink(output / self.export_id / f"part-{part.number:04d}.zip")
        return HostSink(
            self.api,
            self.worker.storage,
            export=self.export_id,
            lease=self.lease_id,
            part=part.number,
            chunk_size=self.chunk_size(plan, part),
            in_flight=self.worker.settings.in_flight,
        )

    async def units(
        self, start: Boundary | None, end: Boundary | None
    ) -> AsyncIterator[tuple[int, dict[str, Any], str | None]]:
        if start is None:
            return
        for phase in range(start.phase, len(PHASES)):
            if end is not None and phase > end.phase:
                return
            after = start.after if phase == start.phase else None
            async for obj, before in self.objects(phase, after):
                if end is not None and phase == end.phase and _object_id(obj) >= end.first:
                    return
                yield phase, obj, before

    async def write_part(
        self, plan: _Plan, part: PartPlan, records: _Records, kept: dict[str, Any] | None
    ) -> dict[str, Any]:
        parts = plan.parts
        end = parts[part.number].start if part.number < len(parts) else None
        sink = self.sink(plan, part, kept)
        self.open_sink = sink
        stream = ZipStream(sink.feed, when=self.created)
        try:
            async for phase, obj, before in self.units(part.start, end):
                await self.write_unit(
                    plan, part.number, stream, sink, records, PHASES[phase], obj, before
                )
                self.objects_done += 1
            if part.number == 1:
                await self.write_front(plan, stream, sink, records)
            stream.finish()
            await sink.pump()
            self.check()
            size, sha256 = await sink.close()
        except BaseException:
            if not isinstance(sink, HashSink):
                await sink.abort()
            raise
        finally:
            self.open_sink = None
        if kept is not None and (size, sha256) != (int(kept["size"]), str(kept["sha256"])):
            raise ExportFailure(
                f"part {part.number}, stored under an earlier lease, does not come out the same "
                "again (another worker version, or inputs deleted since); start a new export"
            )
        log.info("export %s: part %d done (%d bytes)", self.export_id, part.number, size)
        return {"number": part.number, "size": size, "sha256": sha256}

    async def write_unit(
        self,
        plan: _Plan,
        number: int,
        stream: ZipStream,
        sink: Sink,
        records: _Records,
        kind: str,
        obj: dict[str, Any],
        before: str | None,
    ) -> None:
        if kind == "annotation":
            envelope, payload = self.payload(obj)
            task_id = str(envelope["task"]).partition("@")[0]
            path = f"annotations/{task_id}/{envelope['id']}.json"
            assets = {
                asset: plan.asset_paths[asset]
                for asset in native.asset_references(payload["body"])
                if asset in plan.asset_paths
            }
            annotation = native.annotation_document(
                envelope, payload, target_path=self.target_path(plan, envelope), assets=assets
            )
            size, digest = stream.add(path, dumps(annotation))
            records.add(path, number, size, digest, "annotation")
            await sink.pump()
            return
        key = self.open_grant(str(obj["id"]), obj["key"])
        meta = self.meta(key, obj)
        if kind != "asset":
            folder = plan.names.folder(str(obj["id"]))
            path = f"{folder}/{kind}.json"
            document: dict[str, Any] = {"id": obj["id"], "kind": kind}
            if obj.get("parent"):
                document["parent"] = obj["parent"]
            if kind == "series":
                if obj.get("modality"):
                    document["modality"] = obj["modality"]
                if obj.get("deidReceipt"):
                    document["deidReceipt"] = obj["deidReceipt"]
            document["meta"] = meta
            size, digest = stream.add(path, dumps(document))
            records.add(path, number, size, digest, "metadata")
            await sink.pump()
            return
        path = self.asset_path(plan, obj, meta)
        role = "derived" if str(obj["id"]) in plan.derived else "original"
        size, digest = await self.write_asset(stream, sink, path, key, obj, before)
        records.add(path, number, size, digest, role)
        if meta is not None:
            meta_path = path.rsplit("/", 1)[0] + f"/{obj['id']}.json"
            described = {"id": obj["id"], "kind": "asset", "series": obj["parent"], "meta": meta}
            size, digest = stream.add(meta_path, dumps(described))
            records.add(meta_path, number, size, digest, "metadata")
            await sink.pump()

    def target_path(self, plan: _Plan, envelope: dict[str, Any]) -> str | None:
        target = envelope["target"]
        kind, target_id = target["kind"], str(target["id"])
        if kind in ("patient", "study", "series"):
            return plan.names.folder(target_id) if plan.names.kind(target_id) else None
        if kind == "asset":
            return plan.asset_paths.get(target_id)
        task = plan.annotation_tasks.get(target_id)
        return f"annotations/{task}/{target_id}.json" if task is not None else None

    async def fresh(self, obj: dict[str, Any], before: str | None) -> dict[str, Any]:
        """The asset's input again, for a presigned GET that does not expire in the next
        minutes: a page lists a thousand assets, which can take longer than a URL lives."""
        expires = datetime.fromisoformat(str(obj["urlExpires"]).replace("Z", "+00:00"))
        if expires - datetime.now(timezone.utc) > timedelta(minutes=5):
            return obj
        page = await self.api.inputs(self.export_id, self.lease_id, "asset", before, 1)
        found = page["objects"][0] if page["objects"] else None
        if found is None or found.get("id") != obj["id"] or found.get("sha256") != obj["sha256"]:
            raise ExportFailure(f"asset {obj['id']} is no longer among the inputs")
        return dict(found)

    async def ciphertext(self, obj: dict[str, Any], before: str | None) -> AsyncIterator[bytes]:
        """The asset's ciphertext in Range windows, each retried on its own."""
        total = int(obj["size"])
        window = self.worker.settings.window_bytes
        http = self.worker.storage.http
        offset = 0
        asset_id = obj["id"]
        while offset < total:
            self.check()
            last = min(total, offset + window) - 1
            obj = await self.fresh(obj, before)

            async def once(first: int = offset, end: int = last, url: str = obj["url"]) -> bytes:
                response = await http.get(url, headers={"Range": f"bytes={first}-{end}"})
                if response.status_code == 200 and first == 0 and end == total - 1:
                    return response.content
                if response.status_code != 206:
                    raise ApiError(response.status_code, None, f"reading asset {asset_id}")
                return response.content

            data = await retrying(once, f"reading asset {obj['id']}")
            if len(data) != last - offset + 1:
                raise ExportFailure(f"asset {obj['id']}: storage returned another byte range")
            offset += len(data)
            self.bytes_done += len(data)
            yield data

    async def write_asset(
        self,
        stream: ZipStream,
        sink: Sink,
        path: str,
        key: bytes,
        obj: dict[str, Any],
        before: str | None,
    ) -> tuple[int, str]:
        access = obj["key"]

        def header_ok(header: AssetHeader) -> None:
            if header.epoch != int(access["epoch"]):
                raise TrustError(f"asset {obj['id']} is sealed to another epoch than its key")

        decryptor = AssetDecryptor(
            key, str(obj["id"]), length=int(obj["size"]), on_header=header_ok
        )
        digest = hashlib.sha256()
        entry = stream.open(path, compress=False)

        def push(data: bytes) -> None:
            digest.update(data)
            for block in decryptor.update(data):
                entry.write(block)

        try:
            async for data in self.ciphertext(obj, before):
                await asyncio.to_thread(push, data)
                await sink.pump()
            decryptor.finish()
        except Ygg1Error as error:
            raise ExportFailure(
                f"asset {obj['id']} does not decrypt ({error.code}): its ciphertext is damaged"
            ) from None
        if digest.hexdigest() != obj["sha256"]:
            raise ExportFailure(f"asset {obj['id']} does not have the SHA-256 the inputs state")
        size, sha256 = entry.close()
        await sink.pump()
        return size, sha256

    async def write_front(
        self, plan: _Plan, stream: ZipStream, sink: Sink, records: _Records
    ) -> None:
        """Part 1's own files: the project manifests, the dataset card and the export manifest."""
        for version in sorted(plan.manifests):
            path = f"project/manifest-v{version}.json"
            size, digest = stream.add(path, dumps(plan.manifests[version]))
            records.add(path, 1, size, digest, "project-manifest")
        card = self.card(plan)
        for path, data in (
            ("dataset-card.md", native.card_markdown(card)),
            ("dataset-card.json", dumps(card)),
        ):
            size, digest = stream.add(path, data)
            records.add(path, 1, size, digest, "dataset-card")
        await sink.pump()
        await self.write_manifest(plan, stream, sink, records)

    def counts(self, plan: _Plan) -> dict[str, int]:
        keys = ("patients", "studies", "series", "assets", "annotations", "derivedAssets")
        return {key: plan.counts[key] for key in keys}

    def project_info(self) -> dict[str, str]:
        given = self.lease.get("project") or {}
        return {
            "id": self.project,
            "slug": str(given.get("slug") or self.project),
            "title": str(given.get("title") or self.project),
        }

    def card(self, plan: _Plan) -> dict[str, Any]:
        params = plan.params
        project = self.project_info()
        tasks = []
        selected: dict[str, list[str]] = {
            item["task"]: list(item.get("labels") or []) for item in params.tasks
        }
        for task_id in sorted(plan.task_counts):
            versions = sorted(plan.task_versions[task_id])
            definition: dict[str, Any] = {}
            for version in reversed(versions):
                found = next(
                    (
                        t
                        for t in plan.manifests.get(version, {}).get("tasks", [])
                        if t.get("id") == task_id
                    ),
                    None,
                )
                if found is not None:
                    definition = found
                    break
            labels = [
                {"id": label["id"], "name": label.get("name", label["id"])}
                for label in (definition.get("config") or {}).get("labels", [])
                if isinstance(label, dict) and "id" in label
            ]
            if selected.get(task_id):
                labels = [label for label in labels if label["id"] in selected[task_id]]
            tasks.append(
                {
                    "task": task_id,
                    "name": definition.get("name", task_id),
                    "type": definition.get("type", ""),
                    "manifestVersions": versions,
                    "labels": labels,
                    "annotations": plan.task_counts[task_id],
                }
            )
        protocol: dict[str, Any] = {
            "tasks": tasks,
            "statuses": params.statuses or sorted(plan.statuses),
        }
        if "protocol" in params.card:
            protocol["text"] = params.card["protocol"]
        card: dict[str, Any] = {
            "title": params.card.get("title", project["title"]),
        }
        if "summary" in params.card:
            card["summary"] = params.card["summary"]
        card.update(
            {
                "export": self.export_id,
                "created": _iso(self.created),
                "project": {"slug": project["slug"], "title": project["title"]},
                "counts": self.counts(plan),
                "modalities": native.modalities(plan.modalities),
                "deidentification": native.deid_profiles(plan.receipts.items()),
                "riskFlags": dict(sorted(plan.risk_flags.items())),
                "annotationProtocol": protocol,
                "licence": params.licence,
            }
        )
        if "notes" in params.card:
            card["notes"] = params.card["notes"]
        card["attribution"] = native.ATTRIBUTION
        card["generator"] = self.generator()
        return card

    def generator(self) -> dict[str, str]:
        descriptor = self.worker.runner.descriptor
        return {
            "id": str(descriptor.get("id")),
            "version": str(descriptor.get("version")),
            "worker": self.worker.runner.processor_id,
        }

    async def write_manifest(
        self, plan: _Plan, stream: ZipStream, sink: Sink, records: _Records
    ) -> None:
        params = plan.params
        head = {
            "format": native.FORMAT,
            "formatVersion": native.FORMAT_VERSION,
            "export": self.export_id,
            "created": _iso(self.created),
            "generator": self.generator(),
            "project": self.project_info(),
            "manifestVersions": sorted(plan.manifests),
            "selection": {
                "names": params.names,
                "tasks": params.tasks,
                "statuses": params.statuses,
                "counts": self.counts(plan),
            },
            "parts": len(plan.parts),
        }
        text = json.dumps(head, indent=2, ensure_ascii=False)
        entry = stream.open("manifest.json", compress=True)
        entry.write(text[:-2].encode("utf-8") + b',\n  "files": [')
        first = True
        written = 0
        for buffer in (self.part_one_records, self.rest_records):
            for line in buffer.lines():
                entry.write((b"\n    " if first else b",\n    ") + line)
                first = False
                written += 1
                if written % 10_000 == 0:
                    await sink.pump()
                    self.check()
        entry.write(b"\n  ]\n}\n" if not first else b"]\n}\n")
        entry.close()
        await sink.pump()

    part_one_records: _Records
    """The files of part 1, listed first in the manifest."""
    rest_records: _Records
    """The files of parts 2 to n, in the order written."""

    # --- The whole export ---------------------------------------------------------------------

    async def run(self) -> None:
        params = self.parameters()
        destination = self.lease["destination"]
        if destination not in self.worker.destinations:
            raise ExportFailure(f"this worker does not write to the {destination} destination")
        if destination == "worker" and self.worker.settings.output_dir is None:
            raise ExportFailure("this worker keeps no archives (start it with --output-dir)")
        await self.start()
        plan = await self.plan(params)
        log.info(
            "export %s planned: %d parts, %s",
            self.export_id,
            len(plan.parts),
            dict(plan.counts),
        )
        if destination == "worker":
            with contextlib.suppress(ApiError):
                await self.api.beat(self.export_id, self.lease_id, status="uploading")
        kept = {int(p["number"]): p for p in self.lease.get("parts") or []}
        if destination != "host":
            kept = {}
        order = [p.number for p in plan.parts[1:]] + [1]
        self.objects_done = 0
        self.bytes_done = 0
        done: dict[int, dict[str, Any]] = {}
        self.rest_records = _Records()
        self.part_one_records = _Records()
        if 1 in kept and all(p.number in kept for p in plan.parts):
            # Every part, part 1 last, is stored: only the completion was lost.
            done = {
                n: {"number": n, "size": kept[n]["size"], "sha256": kept[n]["sha256"]} for n in kept
            }
        else:
            for number in order:
                part = plan.parts[number - 1]
                target = self.part_one_records if number == 1 else self.rest_records
                done[number] = await self.write_part(plan, part, target, kept.get(number))
                await self.report()
        listed = [done[n] for n in sorted(done)]
        location = None
        if destination == "worker":
            folder = self.worker.settings.output_dir or Path()
            location = self.worker.seal_note(
                self.export_id,
                {
                    "level": "info",
                    "message": f"{socket.gethostname()}:{(folder / self.export_id).resolve()}",
                },
            )
        try:
            await self.api.complete_export(self.export_id, self.lease_id, listed, location)
        except ApiError as error:
            self.guard(error)
            raise
        log.info("export %s is ready (%d parts)", self.export_id, len(listed))

    async def fail(self, message: str) -> None:
        details = self.worker.seal_note(
            self.export_id, {"level": "error", "message": message[:10_000]}
        )
        try:
            await self.api.fail_export(self.export_id, self.lease_id, details)
        except ApiError as error:
            if error.slug == "epoch-mismatch":
                await self.worker.runner.refresh()
                details = self.worker.seal_note(
                    self.export_id, {"level": "error", "message": message[:10_000]}
                )
                await self.api.fail_export(self.export_id, self.lease_id, details)
                return
            raise


def _never(job: Any) -> None:
    raise RuntimeError("an export worker runs no processor jobs")


class ExportWorker:
    """Claims and packages exports for one registered export worker."""

    def __init__(
        self,
        *,
        processor_id: str,
        token: str,
        keys: ProcessorKeys,
        descriptor: bytes,
        state_path: Path,
        api: httpx2.AsyncClient,
        root: bytes | None = None,
        tofu: bool = False,
        storage: httpx2.AsyncClient | None = None,
        wait: int = 30,
        settings: WorkerSettings | None = None,
    ) -> None:
        self.runner = Runner(
            _never,
            processor_id=processor_id,
            token=token,
            keys=keys,
            descriptor=descriptor,
            state_path=state_path,
            api=api,
            root=root,
            tofu=tofu,
            storage=storage,
            wait=wait,
        )
        self.keys = keys
        self.api = ExportApi(api, processor_id, token)
        self.storage = Storage(storage or api)
        self.settings = settings or WorkerSettings()
        if self.settings.chunk_bytes < _MIN_CHUNK:
            raise ValueError("chunks are at least 5 MiB (S3's smallest multipart part)")
        if self.runner.descriptor.get("kind") != "export-worker":
            raise ValueError("the descriptor is not an export worker's")
        self.destinations = frozenset(self.runner.descriptor.get("destinations") or ())
        self.wait = wait
        self.exports_done = 0
        self._stopping = asyncio.Event()
        self._last_purge = -math.inf
        self.current: _Export | None = None

    def stop(self) -> None:
        """Stop claiming; the current export, if any, finishes first."""
        self._stopping.set()

    def seal_note(self, export_id: str, entry: dict[str, Any]) -> dict[str, Any]:
        """A ``job-log`` small object bound to the project and the export, sealed to the epoch
        and signed: failure details, or the ``worker`` destination's location."""
        context = self.runner.context
        note_id = uuid7()
        content = json.dumps(entry, separators=(",", ":")).encode()
        return {
            "id": note_id,
            "content": context.seal(
                note_id, content, BoundContext.job_log(context.project, export_id)
            ),
        }

    async def run(self, *, max_exports: int | None = None) -> None:
        """Claims and packages exports until :meth:`stop`, or ``max_exports`` were handled."""
        await self.runner.refresh()
        backoff = Backoff()
        while not self._stopping.is_set() and (
            max_exports is None or self.exports_done < max_exports
        ):
            await self.purge_due()
            try:
                lease = await self._claim()
                backoff.reset()
            except (ApiError, httpx2.TransportError) as error:
                if isinstance(error, ApiError) and error.status in (401, 403):
                    raise
                delay = backoff.next()
                log.warning("claiming failed (%s); retrying in %.0f s", error, delay)
                with contextlib.suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(self._stopping.wait(), delay)
                continue
            if lease is None:
                continue
            await self.handle(lease)
            self.exports_done += 1

    async def _claim(self) -> dict[str, Any] | None:
        claim = asyncio.ensure_future(self.api.claim_export(self.wait))
        stopping = asyncio.ensure_future(self._stopping.wait())
        done, _ = await asyncio.wait({claim, stopping}, return_when=asyncio.FIRST_COMPLETED)
        stopping.cancel()
        if claim in done:
            return claim.result()
        claim.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            return await claim
        return None

    async def handle(self, lease: dict[str, Any]) -> None:
        """Packages one claimed export to its end: ready, failed, or stopped."""
        if not _canonical_uuid(lease.get("export")):
            # It names files under --output-dir: never a path the server chose.
            log.error("a lease names an export ID that is not a UUID: %r", lease.get("export"))
            return
        if int(lease["epoch"]) != self.runner.context.epoch:
            await self.runner.refresh()
        run = _Export(self, lease)
        self.current = run
        log.info("export %s claimed", run.export_id)
        beats = asyncio.ensure_future(run.heartbeats())
        started = time.monotonic()
        try:
            await run.run()
            log.info("export %s took %.1f s", run.export_id, time.monotonic() - started)
        except StopExport:
            log.warning("export %s stopped: %s", run.export_id, run.reason)
            if run.open_sink is not None:
                await run.open_sink.abort()
        except (httpx2.TransportError, asyncio.TimeoutError) as error:
            # Storage or the API is out of reach: the lease expires and the export is requeued.
            log.error("export %s abandoned: %s", run.export_id, error)
        except Exception as error:
            if isinstance(error, ApiError) and error.slug == "lease-lost":
                run.stop("the lease was lost")
            if run.stopped.is_set():
                log.warning("export %s stopped: %s", run.export_id, run.reason)
            elif isinstance(error, ApiError) and error.retryable:
                log.error("export %s abandoned: %s", run.export_id, error)
            else:
                log.exception("export %s failed", run.export_id)
                message = (
                    str(error)
                    if isinstance(error, (ExportFailure, TrustError))
                    else f"{type(error).__name__}: {error}"
                )
                try:
                    await run.fail(message)
                except (ApiError, httpx2.TransportError) as failure:
                    log.error("export %s: could not report the failure: %s", run.export_id, failure)
        finally:
            run.stopped.set()
            beats.cancel()
            await asyncio.gather(beats, return_exceptions=True)
            self.current = None

    # --- Purges (worker destination) ----------------------------------------------------------

    async def purge_due(self) -> None:
        if self.settings.output_dir is None or "worker" not in self.destinations:
            return
        if time.monotonic() - self._last_purge < self.settings.purge_seconds:
            return
        self._last_purge = time.monotonic()
        try:
            await self.purge()
        except (ApiError, httpx2.TransportError) as error:
            log.warning("purging failed: %s", error)

    async def purge(self) -> list[str]:
        """Deletes the local archives of expired and revoked exports and confirms each."""
        output = self.settings.output_dir
        if output is None:
            return []
        purged = []
        for item in await self.api.purges():
            export_id = str(uuid.UUID(str(item["export"])))
            folder = output / export_id
            await asyncio.to_thread(shutil.rmtree, folder, True)
            await self.api.purged(export_id)
            log.info("export %s: local archive deleted (%s)", export_id, item.get("reason"))
            purged.append(export_id)
        return purged
