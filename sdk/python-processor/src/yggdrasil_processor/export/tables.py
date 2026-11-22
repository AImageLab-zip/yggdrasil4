"""Tables of answers and shapes (``specs/export/native-v1.md`` §7): one table per exported
classification, value or geometry task (a row per annotation) and one for the clinical form (a
row per exported patient), each written as CSV, JSON Lines and Parquet as the parameters ask.

Rows are spooled compressed while the export is planned (:class:`Spool`) and turned into table
rows when part 1 is written, when every entity, asset and manifest version is known. Every format
of a table has the same columns in the same order with the same values; CSV writes booleans as
``true``/``false``, absent values as empty fields and JSON values (geometry coordinates) as
compact JSON text, JSON Lines and Parquet keep them typed (Parquet's JSON columns are strings).
"""

from __future__ import annotations

import csv
import io
import json
import re
import zlib
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from ..labelmap import Geometry
from .zipstream import Entry

__all__ = [
    "TABLE_FORMATS",
    "Column",
    "Spool",
    "Table",
    "answer_columns",
    "answer_values",
    "geometry_values",
    "write_table",
]

Kind = Literal["string", "integer", "number", "boolean", "json"]

TABLE_FORMATS = {"tables-csv": "csv", "tables-jsonl": "jsonl", "tables-parquet": "parquet"}
"""The table formats and their file extensions."""

_ROW_GROUP = 10_000


@dataclass(frozen=True)
class Column:
    name: str
    kind: Kind


@dataclass(frozen=True)
class Table:
    path: str
    """The archive path without its extension (``tables/tasks/<task>``)."""
    columns: list[Column]
    rows: Callable[[], Iterator[dict[str, Any]]]
    """The rows, produced again for each format."""


class Spool:
    """JSON documents kept deflated in memory, read back as often as needed."""

    def __init__(self) -> None:
        self._z: Any = zlib.compressobj(6)
        self._blocks: list[bytes] = []
        self.count = 0

    def add(self, document: Any) -> None:
        line = json.dumps(document, ensure_ascii=False, separators=(",", ":"))
        self._blocks.append(self._z.compress(line.encode("utf-8") + b"\n"))
        self.count += 1

    def __iter__(self) -> Iterator[Any]:
        if self._z is not None:
            self._blocks.append(self._z.flush())
            self._z = None
        inflate = zlib.decompressobj()
        rest = b""
        for block in self._blocks:
            rest += inflate.decompress(block)
            *complete, rest = rest.split(b"\n")
            for line in complete:
                yield json.loads(line)
        rest += inflate.flush()
        if rest.strip():
            yield json.loads(rest)


# --- Answers ------------------------------------------------------------------------------------


def _family(type_ref: str) -> str:
    return type_ref.split("@")[0]


def _options(type_ref: str, config: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    family = _family(type_ref)
    key = "scale" if family == "ygg.classification.ordinal" else "options"
    found = config.get(key)
    return [o for o in found if isinstance(o, Mapping) and "id" in o] if found else []


RECORDINGS_SEEN = "\x00recordings"
"""In ``seen``: a free-text task's answers hold dictation recordings."""


def answer_columns(
    base: str | None, type_ref: str, config: Mapping[str, Any], seen: Iterable[str] = ()
) -> list[Column]:
    """The answer columns of a task or form field. ``base`` names them (a form field's ID);
    without it, the type's own word does (``choice``, ``level``, ``value``, ``text``, ``body``).
    ``seen`` adds a multiple choice's options that the answers hold but the definition lacks."""
    family = _family(type_ref)
    if family == "ygg.classification.single":
        b = base or "choice"
        return [Column(b, "string"), Column(f"{b}.name", "string")]
    if family == "ygg.classification.ordinal":
        b = base or "level"
        return [Column(b, "string"), Column(f"{b}.name", "string"), Column(f"{b}.rank", "integer")]
    if family == "ygg.classification.multi":
        b = base or "choice"
        listed = [str(o["id"]) for o in _options(type_ref, config)]
        extra = sorted(set(seen) - set(listed))
        return [Column(f"{b}.{option}", "boolean") for option in [*listed, *extra]]
    if family == "ygg.classification.boolean":
        return [Column(base or "value", "boolean")]
    if family == "ygg.value.number":
        b = base or "value"
        unit = [Column(f"{b}.unit", "string")] if isinstance(config.get("unit"), str) else []
        return [Column(b, "number"), *unit]
    if family == "ygg.value.text":
        b = base or "text"
        voiced = config.get("voice") == "transcript-and-audio" or RECORDINGS_SEEN in set(seen)
        return [Column(b, "string"), *([Column(f"{b}.recordings", "json")] if voiced else [])]
    if family == "ygg.ontology.term":
        if config.get("multiple") is True:
            b = base or "terms"
            return [Column(b, "json"), *(Column(f"{b}.{p}", "json") for p in _TERM_PARTS)]
        b = base or "term"
        return [Column(b, "string"), *(Column(f"{b}.{p}", "string") for p in _TERM_PARTS)]
    if family == "ygg.attachment.file":
        b = base or "files"
        return [Column(f"{b}.count", "integer"), Column(b, "json")]
    if family in _TEMPORAL:
        b = base or _TEMPORAL[family]
        return [Column(f"{b}.count", "integer"), Column(b, "json")]
    if family == "ygg.temporal.phases":
        b = base or "phases"
        return [Column(f"{b}.count", "integer"), Column(b, "json")]
    return [Column(base or "body", "json")]


_TEMPORAL = {
    "ygg.temporal.interval": "intervals",
    "ygg.temporal.frame-tag": "tags",
    "ygg.signal.interval": "intervals",
    "ygg.signal.event": "events",
}
"""The temporal types and the body list each keeps: intervals, or tagged frames; and the
signal types: intervals and events in seconds, with channels."""


def _phases(body: Mapping[str, Any], names: Mapping[str, str]) -> list[dict[str, Any]]:
    """A phases body's phases: each marker until the next one, the last until the end of the
    axis, in seconds and, on a video, frames (both ends included)."""
    markers = [m for m in (body.get("markers") or []) if isinstance(m, Mapping)]
    duration = body.get("duration")
    frames = body.get("frames")
    out: list[dict[str, Any]] = []
    for index, marker in enumerate(markers):
        following = markers[index + 1] if index + 1 < len(markers) else None
        phase: dict[str, Any] = {
            "label": marker.get("label"),
            "name": names.get(str(marker.get("label"))),
            "start": marker.get("time"),
            "end": following.get("time") if following is not None else duration,
        }
        frame = marker.get("frame")
        if isinstance(frame, int):
            phase["startFrame"] = frame
            if following is not None and isinstance(following.get("frame"), int):
                phase["endFrame"] = following["frame"] - 1
            elif isinstance(frames, int):
                phase["endFrame"] = frames - 1
        out.append(phase)
    return out


_TERM_PARTS = ("name", "system", "code")
"""A coded term's columns beside its ID: its meaning and its code."""


def _codes(config: Mapping[str, Any], key: str) -> dict[str, Mapping[str, Any]]:
    """The codes of a config's terms, by ID."""
    found = config.get(key)
    return {
        str(item["id"]): item["code"]
        for item in (found if isinstance(found, list) else [])
        if isinstance(item, Mapping) and "id" in item and isinstance(item.get("code"), Mapping)
    }


def answer_values(
    base: str | None,
    type_ref: str,
    config: Mapping[str, Any],
    body: Mapping[str, Any] | None,
    names: Mapping[str, str],
    paths: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """An answer's values by column (absent answer: every column empty). ``names`` maps option,
    level and term IDs to their names; ``paths`` maps an attachment's assets to their
    archive paths."""
    family = _family(type_ref)
    out: dict[str, Any] = {}
    if family == "ygg.classification.single":
        b = base or "choice"
        choice = body.get("choice") if body else None
        out[b] = choice
        out[f"{b}.name"] = names.get(choice) if isinstance(choice, str) else None
    elif family == "ygg.classification.ordinal":
        b = base or "level"
        level = body.get("level") if body else None
        out[b] = level
        out[f"{b}.name"] = names.get(level) if isinstance(level, str) else None
        scale = [str(o["id"]) for o in _options(type_ref, config)]
        out[f"{b}.rank"] = scale.index(level) + 1 if level in scale else None
    elif family == "ygg.classification.multi":
        b = base or "choice"
        chosen = body.get("choices") if body else None
        if isinstance(chosen, list):
            for option in chosen:
                out[f"{b}.{option}"] = True
            out["__chosen__"] = [str(option) for option in chosen]
        out["__multi__"] = b
    elif family in ("ygg.classification.boolean", "ygg.value.number"):
        b = base or "value"
        out[b] = body.get("value") if body else None
        if isinstance(config.get("unit"), str):
            out[f"{b}.unit"] = config["unit"]
    elif family == "ygg.value.text":
        b = base or "text"
        out[b] = body.get("text") if body else None
        listed = (body.get("recordings") or []) if body else []
        recordings = [r for r in listed if isinstance(r, Mapping)]
        if recordings:
            out[f"{b}.recordings"] = [
                {
                    "mediaType": r.get("mediaType"),
                    "size": r.get("size"),
                    "duration": r.get("duration"),
                    "asset": r.get("asset"),
                    "path": (paths or {}).get(str(r.get("asset"))),
                }
                for r in recordings
            ]
    elif family == "ygg.ontology.term":
        picked = [str(t) for t in body.get("terms") or []] if body else []
        codes = _codes(config, "terms")

        def part(term: str, name: str) -> Any:
            if name == "name":
                return names.get(term)
            code = codes.get(term)
            return code.get(name) if code is not None else None

        if config.get("multiple") is True:
            b = base or "terms"
            if body is not None:
                out[b] = picked
                for name in _TERM_PARTS:
                    out[f"{b}.{name}"] = [part(term, name) for term in picked]
        else:
            b = base or "term"
            first = picked[0] if picked else None
            out[b] = first
            for name in _TERM_PARTS:
                out[f"{b}.{name}"] = part(first, name) if first is not None else None
    elif family == "ygg.attachment.file":
        b = base or "files"
        files = [f for f in (body.get("files") or []) if isinstance(f, Mapping)] if body else []
        if body is not None:
            out[f"{b}.count"] = len(files)
            out[b] = [
                {
                    "name": f.get("name"),
                    "mediaType": f.get("mediaType"),
                    "size": f.get("size"),
                    "asset": f.get("asset"),
                    "path": (paths or {}).get(str(f.get("asset"))),
                }
                for f in files
            ]
    elif family in _TEMPORAL:
        b = base or _TEMPORAL[family]
        items = (
            [item for item in (body.get(_TEMPORAL[family]) or []) if isinstance(item, Mapping)]
            if body
            else []
        )
        if body is not None:
            out[f"{b}.count"] = len(items)
            # Each interval or tag with its label's name; frames from 0, times in seconds.
            out[b] = [{**item, "name": names.get(str(item.get("label")))} for item in items]
    elif family == "ygg.temporal.phases":
        b = base or "phases"
        if body is not None:
            phases = _phases(body, names)
            out[f"{b}.count"] = len(phases)
            out[b] = phases
    else:
        out[base or "body"] = dict(body) if body is not None else None
    return out


def finish_values(values: dict[str, Any], columns: Sequence[Column]) -> dict[str, Any]:
    """Fills a row to its columns: a multiple choice's unchosen options are ``false`` (``null``
    when the question is unanswered), anything else absent is ``null``."""
    base = values.pop("__multi__", None)
    answered = values.pop("__chosen__", None) is not None
    row: dict[str, Any] = {}
    for column in columns:
        if column.name in values:
            row[column.name] = values[column.name]
        elif base is not None and column.name.startswith(f"{base}.") and answered:
            row[column.name] = False
        else:
            row[column.name] = None
    return row


# --- Geometry -----------------------------------------------------------------------------------


def _lps(geometry: Geometry, index: Sequence[float]) -> list[float]:
    return [
        geometry.origin[r]
        + sum(index[a] * geometry.spacing[a] * geometry.direction[a][r] for a in range(3))
        for r in range(3)
    ]


def _voxel(geometry: Geometry, lps: Sequence[float]) -> list[float]:
    offset = [lps[r] - geometry.origin[r] for r in range(3)]
    return [
        sum(offset[r] * geometry.direction[a][r] for r in range(3)) / geometry.spacing[a]
        for a in range(3)
    ]


def _positions(shape: Mapping[str, Any]) -> Any:
    kind = shape.get("type")
    if kind == "Point":
        return shape.get("coordinates")
    if kind == "Box":
        return [shape.get("min"), shape.get("max")]
    if kind in ("Polygon", "LineString", "MultiLineString"):
        return shape.get("coordinates")
    if kind == "VertexSet":
        # A mesh region's vertex indices, as stored.
        return shape.get("indices")
    if kind in ("Ellipse", "OrientedBox"):
        # Its centre, then the end of each axis (positions, so they convert like any other).
        center = shape.get("center")
        axes = shape.get("axes")
        if not isinstance(center, list) or not isinstance(axes, list):
            return None
        return [center] + [
            [c + a for c, a in zip(center, axis, strict=False)]
            for axis in axes
            if isinstance(axis, list)
        ]
    return None


def _convert(value: Any, convert: Callable[[Sequence[float]], list[float]]) -> Any:
    if isinstance(value, list) and value and all(isinstance(v, (int, float)) for v in value):
        return [round(v, 6) for v in convert(value)]
    if isinstance(value, list):
        return [_convert(v, convert) for v in value]
    return value


GEOMETRY_COLUMNS = [
    Column("label", "string"),
    Column("label.name", "string"),
    Column("space", "string"),
    Column("frame", "integer"),
    Column("track", "string"),
    Column("outside", "boolean"),
    Column("interpolated", "boolean"),
    Column("shape", "string"),
    Column("coordinates", "json"),
    Column("lps", "json"),
]
"""A shape's columns: ``coordinates`` in volume coordinates (voxel indices of the series'
canonical geometry, or pixels of a 2D asset), ``lps`` the same positions in patient millimetres
when the series' geometry is known. A point is ``[x, y(, z)]``, a box ``[min, max]``, a polygon
its rings, a line its positions, a set of lines its lines, an ellipse or oriented box its centre
then the end of each axis. ``track`` (since 1.41.0) is the object a shape on a frame follows: its
payload's ``track``, else its own annotation ID; ``outside`` (since 1.47.0) is true on a keyframe
marking its track out of view, ``interpolated`` on a row the export added for a frame between or
after a track's keyframes (parameter ``trackFrames``). On a surface mesh (``space`` ``mesh``), a
landmark is its ``[x, y, z]`` in the mesh's own coordinates and a region (``VertexSet``) the
indices of its vertices."""

MEASURED: dict[str, tuple[str, ...]] = {
    "ygg.geometry.probe": ("value",),
    "ygg.geometry.line": ("length",),
    "ygg.geometry.polyline": ("length",),
    "ygg.geometry.angle": ("angle",),
    "ygg.geometry.cobb": ("angle",),
    "ygg.geometry.bidirectional": ("longAxis", "shortAxis"),
    "ygg.geometry.box": ("area", "perimeter", "volume", "mean", "sd", "min", "max"),
    "ygg.geometry.polygon": ("area", "perimeter", "mean", "sd", "min", "max"),
    "ygg.geometry.freehand": ("area", "perimeter", "mean", "sd", "min", "max"),
    "ygg.geometry.ellipse": ("area", "perimeter", "mean", "sd", "min", "max"),
    "ygg.geometry.oriented-box": ("area", "perimeter", "volume", "mean", "sd", "min", "max"),
}
"""The measurements (``common/v1`` ``Measurements``) a geometry type's table lists, by
type ID; ``ygg.geometry.point`` measures nothing."""

_STATISTICS = ("mean", "sd", "min", "max")


def measurement_columns(type_ref: str) -> list[Column]:
    """A geometry type's measurement columns: ``scale`` when it measures lengths, each quantity
    and its ``.unit``, and ``samples`` when it reads image values inside its outline."""
    quantities = MEASURED.get(type_ref.partition("@")[0], ())
    columns: list[Column] = []
    if any(q not in ("angle", "value", *_STATISTICS) for q in quantities):
        columns.append(Column("scale", "string"))
    for quantity in quantities:
        columns += [Column(quantity, "number"), Column(f"{quantity}.unit", "string")]
    if any(q in _STATISTICS for q in quantities):
        columns.append(Column("samples", "integer"))
    return columns


def measurement_values(body: Mapping[str, Any] | None, type_ref: str) -> dict[str, Any]:
    """The measurements a body keeps, as :func:`measurement_columns` lists them."""
    measured = body.get("measurements") if body else None
    if not isinstance(measured, Mapping):
        return {}
    out: dict[str, Any] = {"scale": measured.get("scale"), "samples": measured.get("samples")}
    for quantity in MEASURED.get(type_ref.partition("@")[0], ()):
        value = measured.get(quantity)
        if isinstance(value, Mapping):
            out[quantity] = value.get("value")
            out[f"{quantity}.unit"] = value.get("unit")
    return out


def geometry_values(
    body: Mapping[str, Any] | None,
    selector: Mapping[str, Any] | None,
    geometry: Geometry | None,
    names: Mapping[str, str],
    *,
    track: str | None = None,
    outside: bool = False,
    interpolated: bool = False,
) -> dict[str, Any]:
    """A geometry annotation's values: its label and its shape in volume coordinates (§7);
    on a frame (a ``pixel`` selector naming one), ``track`` too: the object it follows, whether
    the keyframe marks it out of view and whether the row is one the export interpolated."""
    label = body.get("label") if body else None
    out: dict[str, Any] = {
        "label": label,
        "label.name": names.get(label) if isinstance(label, str) else None,
    }
    if not selector:
        return out
    space = selector.get("space")
    shape = selector.get("geometry")
    out["frame"] = selector.get("frame") if space == "pixel" else None
    framed = out["frame"] is not None
    out["track"] = track if framed else None
    out["outside"] = outside if framed else None
    out["interpolated"] = interpolated if framed else None
    if not isinstance(shape, Mapping):
        out["space"] = space
        return out
    out["shape"] = shape.get("type")
    positions = _positions(shape)
    if (
        space == "patient-LPS"
        and geometry is not None
        and selector.get("frameOfReference") == ("series")
    ):
        out["space"] = "voxel"
        out["coordinates"] = _convert(positions, lambda p: _voxel(geometry, p))
        out["lps"] = positions
    elif space == "voxel":
        out["space"] = "voxel"
        out["coordinates"] = positions
        if geometry is not None:
            out["lps"] = _convert(positions, lambda p: _lps(geometry, p))
    else:
        out["space"] = space
        out["coordinates"] = positions
        if space == "patient-LPS":
            out["lps"] = positions
    return out


# --- Writing ------------------------------------------------------------------------------------


_FORMULA_START = re.compile(r"^ *[=+\-@\t\r]")
"""What a spreadsheet reads as the start of a formula, leading spaces aside (the patient-mapping
file's rule, packages/upload/src/mapping.ts)."""


def _csv_cell(value: Any, kind: Kind) -> str:
    if value is None:
        return ""
    if kind == "boolean":
        return "true" if value else "false"
    if kind == "json":
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    text = str(value)
    # Members' text must open as text, never run as a formula in the reader's spreadsheet (audit
    # SEC2-16): a formula-like value, or one already starting with the apostrophe, gets one more.
    if kind == "string" and (_FORMULA_START.match(text) or text.startswith("'")):
        return "'" + text
    return text


def _csv(entry: Entry, table: Table) -> Iterator[None]:
    text = io.StringIO()
    writer = csv.writer(text, lineterminator="\n")
    writer.writerow([column.name for column in table.columns])
    for count, row in enumerate(table.rows(), 1):
        writer.writerow([_csv_cell(row.get(c.name), c.kind) for c in table.columns])
        if count % 1000 == 0:
            entry.write(text.getvalue().encode("utf-8"))
            text.seek(0)
            text.truncate()
            yield
    entry.write(text.getvalue().encode("utf-8"))


def _jsonl(entry: Entry, table: Table) -> Iterator[None]:
    lines: list[bytes] = []
    for row in table.rows():
        ordered = {column.name: row.get(column.name) for column in table.columns}
        lines.append(json.dumps(ordered, ensure_ascii=False, separators=(",", ":")).encode())
        if len(lines) >= 1000:
            entry.write(b"\n".join(lines) + b"\n")
            lines = []
            yield
    if lines:
        entry.write(b"\n".join(lines) + b"\n")


class _EntryFile(io.RawIOBase):
    """A write-only file over a zip entry, for pyarrow's Parquet writer."""

    def __init__(self, entry: Entry) -> None:
        self._entry = entry
        self._position = 0

    def writable(self) -> bool:
        return True

    def write(self, data: Any) -> int:
        chunk = bytes(data)
        self._entry.write(chunk)
        self._position += len(chunk)
        return len(chunk)

    def tell(self) -> int:
        return self._position


def parquet_available() -> bool:
    try:
        import pyarrow
        import pyarrow.parquet  # noqa: F401
    except ImportError:
        return False
    return True


def _parquet(entry: Entry, table: Table) -> Iterator[None]:
    import pyarrow as pa
    import pyarrow.parquet as pq

    types = {
        "string": pa.string(),
        "integer": pa.int64(),
        "number": pa.float64(),
        "boolean": pa.bool_(),
        "json": pa.string(),
    }
    schema = pa.schema([pa.field(c.name, types[c.kind]) for c in table.columns])

    def cell(value: Any, kind: Kind) -> Any:
        if value is None:
            return None
        if kind == "json":
            return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        if kind == "number":
            return float(value)
        return value

    sink = _EntryFile(entry)
    with pq.ParquetWriter(sink, schema, compression="zstd") as writer:
        batch: dict[str, list[Any]] = {c.name: [] for c in table.columns}
        size = 0
        for row in table.rows():
            for column in table.columns:
                batch[column.name].append(cell(row.get(column.name), column.kind))
            size += 1
            if size >= _ROW_GROUP:
                writer.write_table(pa.Table.from_pydict(batch, schema=schema))
                batch = {c.name: [] for c in table.columns}
                size = 0
                yield
        if size:
            writer.write_table(pa.Table.from_pydict(batch, schema=schema))


WRITERS: dict[str, Callable[[Entry, Table], Iterator[None]]] = {
    "csv": _csv,
    "jsonl": _jsonl,
    "parquet": _parquet,
}


def write_table(entry: Entry, table: Table, extension: str) -> Iterator[None]:
    """Writes ``table`` in the format of ``extension`` into ``entry``, pausing (yielding) after
    every batch of rows so that the caller can drain the archive's sink."""
    yield from WRITERS[extension](entry, table)
