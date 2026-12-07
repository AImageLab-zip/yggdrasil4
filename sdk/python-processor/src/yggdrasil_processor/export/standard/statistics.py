"""The statistics report (``statistics-report``, ``specs/export/native-v1.md`` §11.9): what the
web app's statistics page computed in the browser until 1.67.0, computed by the export worker
on the export's decrypted annotations, so it costs no browser anything and works the same on
projects with end-to-end encryption.

Files under ``statistics-report/``:

- ``report.json``: every figure below, machine-readable;
- ``report.html``: the same as one self-contained page (no script, no remote resource);
- ``methods.md``: a methods paragraph for a paper, from the figures;
- ``dataset.csv``, ``readers.csv``, ``labels.csv``, ``agreement.csv``, ``human-ai.csv``,
  ``corrections.csv``: the tables;
- ``yggdrasil-report.json``: as every standard format, the annotations read and those left out.

**Readings.** A reading is a member's annotation (``user-<id>``) of its first reading;
processors' outputs (``processor-<id>``), imported datasets (``dataset-<name>``) and consensus
results are compared with readings but are none. An item is a task's target (and, on videos,
frame). Agreement compares the submitted readings of items that two or more members read:

- choices (single, yes or no) and ordinal levels: Fleiss' kappa, Krippendorff's alpha (nominal,
  or ordinal on the task's scale), the mean of Cohen's kappa over pairs of members with two or
  more items in common, and the share of items where every reader agreed;
- numbers: Krippendorff's interval alpha and the one-way ICC(1,1), plus ICC(2,1) and ICC(3,1)
  when the same members read every item;
- masks: Dice and IoU per label between each pair of members on an item, averaged;
- 2D shapes (boxes, polygons, freehand outlines, ellipses, oriented boxes): the union of each
  member's shapes of a label on an image, rasterised on the pixel grid, then as masks.

**Human and AI** compares each processor's and imported dataset's annotations with each member's
submitted reading of the same item, with the same measures (share of equal answers and Cohen's
kappa for choices). **Corrections** counts members' annotations derived from another annotation
(``provenance.derivedFrom``): from a processor's, a dataset's or a member's, and how many kept the
answer or how much of the shape (Dice with the source, for shapes and masks).
"""

from __future__ import annotations

import csv
import html
import io
import itertools
import math
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, ClassVar, Literal

from ...labelmap import Geometry
from ..native import dumps
from ..plugins import AnnotationInfo, AssetInfo, EntityInfo, Exporter, ExportView, Output
from . import agreement as m
from .common import LabelmapUse, Report, labelmap_error, mask_array

if TYPE_CHECKING:
    import numpy as np
    import numpy.typing as npt

__all__ = ["StatisticsExporter", "polygon_mask"]

FORMAT = "statistics-report"

_CHOICE = {
    "ygg.classification.single": "choice",
    "ygg.classification.boolean": "value",
    "ygg.classification.ordinal": "level",
}
_SHAPES = frozenset(
    {
        "ygg.geometry.box",
        "ygg.geometry.polygon",
        "ygg.geometry.freehand",
        "ygg.geometry.ellipse",
        "ygg.geometry.oriented-box",
    }
)
_LABELMAP = "ygg.segmentation.labelmap"
_NUMBER = "ygg.value.number"


def _kind(reader: str) -> str:
    """``member``, ``processor``, ``dataset``, ``consensus`` or ``second-reading``."""
    if reader == "consensus":
        return "consensus"
    if reader.endswith("-reading-2"):
        return "second-reading"
    if reader.startswith("user-"):
        return "member"
    if reader.startswith("processor-"):
        return "processor"
    return "dataset"


def outline(geometry: Mapping[str, Any]) -> list[list[tuple[float, float]]] | None:
    """A 2D shape's rings (outer first) in pixel-centre coordinates, or None."""
    kind = geometry.get("type")
    if kind == "Box":
        (x0, y0), (x1, y1) = geometry["min"], geometry["max"]
        return [[(x0, y0), (x1, y0), (x1, y1), (x0, y1)]]
    if kind == "Polygon":
        return [[(float(x), float(y)) for x, y, *_ in ring] for ring in geometry["coordinates"]]
    centre, axes = geometry.get("center"), geometry.get("axes")
    if kind in ("Ellipse", "OrientedBox") and centre and axes and len(axes) == 2:
        (cx, cy), (ax, ay), (bx, by) = centre[:2], axes[0][:2], axes[1][:2]
        if kind == "OrientedBox":
            return [
                [
                    (cx + s * ax + t * bx, cy + s * ay + t * by)
                    for s, t in ((1, 1), (-1, 1), (-1, -1), (1, -1))
                ]
            ]
        return [
            [
                (cx + math.cos(a) * ax + math.sin(a) * bx, cy + math.cos(a) * ay + math.sin(a) * by)
                for a in (2 * math.pi * n / 64 for n in range(64))
            ]
        ]
    return None


def _area(ring: Sequence[tuple[float, float]]) -> float:
    total = 0.0
    for (x0, y0), (x1, y1) in zip(ring, [*ring[1:], ring[0]], strict=True):
        total += x0 * y1 - x1 * y0
    return abs(total) / 2


def polygon_mask(
    shapes: Iterable[Sequence[Sequence[tuple[float, float]]]], box: tuple[int, int, int, int]
) -> npt.NDArray[np.bool_]:
    """The pixels of ``box`` (``x0, y0, width, height``) whose centres lie inside any of the
    shapes (each a list of rings, holes by the even-odd rule): their union."""
    import numpy as np

    x0, y0, width, height = box
    xs = np.arange(x0, x0 + width, dtype=np.float64)
    ys = np.arange(y0, y0 + height, dtype=np.float64)[:, None]
    union = np.zeros((height, width), dtype=bool)
    for rings in shapes:
        inside = np.zeros((height, width), dtype=bool)
        for ring in rings:
            points = list(ring)
            if len(points) > 1 and points[0] == points[-1]:
                points = points[:-1]
            for (ax, ay), (bx, by) in zip(points, [*points[1:], points[0]], strict=True):
                if ay == by:
                    continue
                crosses = (ys >= min(ay, by)) & (ys < max(ay, by))
                at = ax + (ys - ay) * (bx - ax) / (by - ay)
                inside ^= crosses & (xs < at)
        union |= inside
    return union


def _bounds(rings: Iterable[Sequence[Sequence[tuple[float, float]]]]) -> tuple[int, int, int, int]:
    points = [p for shape in rings for ring in shape for p in ring]
    x0 = math.floor(min(x for x, _ in points))
    y0 = math.floor(min(y for _, y in points))
    x1 = math.ceil(max(x for x, _ in points)) + 1
    y1 = math.ceil(max(y for _, y in points)) + 1
    return x0, y0, x1 - x0, y1 - y0


@dataclass
class _Reading:
    id: str
    task: str
    family: str
    item: tuple[str, str, int | None]
    """(target kind, target ID, frame)."""
    reader: str
    kind: str
    status: str
    derived_from: tuple[str, ...]
    answer: Any = None
    """A choice, level, boolean, number, sorted tuple of choices, or for shapes (label, rings)."""
    mask: LabelmapUse | None = None


@dataclass
class _Task:
    id: str
    family: str = ""
    readings: list[_Reading] = field(default_factory=list)


def _fmt(value: float | None, digits: int = 3) -> str:
    return "" if value is None else f"{value:.{digits}f}"


def _csv(header: Sequence[str], rows: Iterable[Sequence[Any]]) -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(header)
    for row in rows:
        writer.writerow(["" if v is None else v for v in row])
    return buffer.getvalue().encode("utf-8")


class StatisticsExporter(Exporter):
    """The statistics report of an export's annotations."""

    formats: ClassVar[tuple[str, ...]] = (FORMAT,)

    @classmethod
    def missing(cls) -> str | None:
        try:
            import numpy  # noqa: F401
        except ImportError:
            return "numpy: install yggdrasil-processor[export,formats]"
        return None

    def __init__(self, formats: frozenset[str]) -> None:
        super().__init__(formats)
        self.entities: Counter[str] = Counter()
        self.modalities: Counter[str] = Counter()
        self.sites: Counter[str] = Counter()
        self.images = 0
        self.tasks: dict[str, _Task] = {}
        self.by_id: dict[str, _Reading] = {}
        self.masks: set[str] = set()
        self.sizes: dict[str, tuple[int, int]] = {}
        self.series_of: dict[str, str] = {}
        self.skipped: list[dict[str, str]] = []

    # --- Planning --------------------------------------------------------------------------

    def entity(self, view: ExportView, entity: EntityInfo) -> None:
        self.entities[entity.kind] += 1
        if entity.kind == "series" and entity.modality:
            self.modalities[entity.modality] += 1
        if entity.kind == "patient" and entity.site:
            self.sites[entity.site] += 1

    def annotation(self, view: ExportView, annotation: AnnotationInfo) -> None:
        kind, target = annotation.target
        frame = annotation.envelope.get("frame")
        if frame is None and annotation.selector:
            frame = annotation.selector.get("frame")
        provenance = annotation.envelope.get("provenance") or {}
        reading = _Reading(
            annotation.id,
            annotation.task,
            annotation.family,
            (kind, target, frame if isinstance(frame, int) else None),
            annotation.reader,
            _kind(annotation.reader),
            annotation.status,
            tuple(str(i) for i in provenance.get("derivedFrom") or ()),
        )
        family = annotation.family
        body = annotation.body
        if family in _CHOICE:
            value = body.get(_CHOICE[family])
            reading.answer = value if isinstance(value, (str, bool)) else None
        elif family == "ygg.classification.multi":
            choices = body.get("choices")
            reading.answer = (
                tuple(sorted(str(c) for c in choices)) if isinstance(choices, list) else None
            )
        elif family == _NUMBER:
            value = body.get("value")
            numeric = isinstance(value, (int, float)) and not isinstance(value, bool)
            reading.answer = float(value) if numeric and value is not None else None
        elif family in _SHAPES:
            geometry = (annotation.selector or {}).get("geometry")
            rings = outline(geometry) if isinstance(geometry, Mapping) else None
            label = body.get("label")
            if rings and (annotation.selector or {}).get("space") == "pixel":
                reading.answer = (label if isinstance(label, str) else "", rings)
        elif family == _LABELMAP:
            use = LabelmapUse.of(annotation)
            if use is not None:
                reading.mask = use
                self.masks.add(use.mask)
        task = self.tasks.setdefault(annotation.task, _Task(annotation.task))
        task.family = task.family or family
        task.readings.append(reading)
        self.by_id[reading.id] = reading

    def asset(self, view: ExportView, asset: AssetInfo) -> bool:
        if asset.derived:
            return asset.id in self.masks
        self.images += 1
        self.series_of[asset.id] = asset.parent
        meta = asset.meta or {}
        for key in ("image", "video"):
            part = meta.get(key)
            if isinstance(part, Mapping) and part.get("width") and part.get("height"):
                self.sizes[asset.id] = (int(part["width"]), int(part["height"]))
        dicom = meta.get("dicom")
        if isinstance(dicom, Mapping) and dicom.get("columns") and dicom.get("rows"):
            self.sizes.setdefault(asset.id, (int(dicom["columns"]), int(dicom["rows"])))
        return False

    # --- Writing ---------------------------------------------------------------------------

    def _geometry(self, view: ExportView, item: tuple[str, str, int | None]) -> Geometry | None:
        kind, target, _ = item
        if kind == "series":
            return view.geometry(target)
        size = self.sizes.get(target)
        return Geometry.pixel(*size) if size else None

    async def _mask(
        self, view: ExportView, reading: _Reading, numbers: Mapping[str, int]
    ) -> npt.NDArray[np.uint16] | None:
        use = reading.mask
        if use is None:
            return None
        values = {value: numbers[label] for value, label in use.segments if label in numbers}
        try:
            plaintext = await view.read(use.mask)
            return await view.run(mask_array, plaintext, self._geometry(view, reading.item), values)
        except Exception as error:  # the mask reader raises many types
            self.skipped.append({"annotation": reading.id, "reason": labelmap_error(error)})
            return None

    async def write(self, view: ExportView, out: Output) -> None:
        report: dict[str, Any] = {
            "format": FORMAT,
            "export": view.export_id,
            "created": view.created.isoformat(),
            "project": dict(view.project),
            "dataset": {
                "patients": self.entities["patient"],
                "studies": self.entities["study"],
                "series": self.entities["series"],
                "images": self.images,
                "modalities": dict(sorted(self.modalities.items())),
                "patientsBySite": dict(sorted(self.sites.items())),
            },
            "tasks": [],
        }
        reader_rows: list[list[Any]] = []
        label_rows: list[list[Any]] = []
        agreement_rows: list[list[Any]] = []
        human_ai_rows: list[list[Any]] = []
        correction_rows: list[list[Any]] = []
        for task_id in sorted(self.tasks):
            task = self.tasks[task_id]
            definition = view.task(task_id)
            name = str(view.text(definition.get("name")) or task_id)
            terms = self._terms(view, task)
            summary = await self._task(view, task, terms)
            summary["name"] = name
            report["tasks"].append(summary)
            for reader, counts in sorted(summary["readers"].items()):
                reader_rows.append(
                    [task_id, reader, _kind(reader), *(counts.get(s, 0) for s in _STATUSES)]
                )
            for label in summary["labels"]:
                label_rows.append(
                    [task_id, label["id"], label["name"], label["count"], label.get("size")]
                )
            for row in summary["agreement"]:
                agreement_rows.append(
                    [task_id, row["measure"], row.get("label", ""), row["value"], row["items"]]
                )
            for row in summary["humanAi"]:
                human_ai_rows.append(
                    [
                        task_id,
                        row["source"],
                        row["measure"],
                        row.get("label", ""),
                        row["value"],
                        row["items"],
                    ]
                )
            for row in summary["corrections"]:
                correction_rows.append(
                    [task_id, row["from"], row["count"], row["unchanged"], row.get("dice")]
                )
            view.check()
        report["skipped"] = self.skipped
        report["methods"] = methods(report)
        await out.add(f"{FORMAT}/report.json", dumps(report))
        await out.add(f"{FORMAT}/report.html", render_html(report).encode("utf-8"))
        await out.add(f"{FORMAT}/methods.md", (report["methods"] + "\n").encode("utf-8"))
        dataset = report["dataset"]
        await out.add(
            f"{FORMAT}/dataset.csv",
            _csv(
                ["measure", "value"],
                [
                    *((k, dataset[k]) for k in ("patients", "studies", "series", "images")),
                    *((f"series:{k}", v) for k, v in dataset["modalities"].items()),
                    *((f"patients:site:{k}", v) for k, v in dataset["patientsBySite"].items()),
                ],
            ),
        )
        await out.add(
            f"{FORMAT}/readers.csv", _csv(["task", "reader", "kind", *_STATUSES], reader_rows)
        )
        await out.add(
            f"{FORMAT}/labels.csv", _csv(["task", "label", "name", "count", "size"], label_rows)
        )
        await out.add(
            f"{FORMAT}/agreement.csv",
            _csv(["task", "measure", "label", "value", "items"], agreement_rows),
        )
        await out.add(
            f"{FORMAT}/human-ai.csv",
            _csv(["task", "source", "measure", "label", "value", "items"], human_ai_rows),
        )
        await out.add(
            f"{FORMAT}/corrections.csv",
            _csv(["task", "from", "count", "unchanged", "dice"], correction_rows),
        )
        left = Report(FORMAT, written=sum(len(t.readings) for t in self.tasks.values()))
        for skipped in self.skipped:
            left.skip("annotation", skipped["annotation"], skipped["reason"])
        await left.write(out)

    @staticmethod
    def _terms(view: ExportView, task: _Task) -> list[dict[str, Any]]:
        key = {"ygg.classification.ordinal": "scale"}.get(
            task.family, "options" if task.family.startswith("ygg.classification.") else "labels"
        )
        selected = view.selected_labels(task.id) if key == "labels" else None
        return [t for t in view.terms(task.id, key) if selected is None or t["id"] in selected]

    async def _task(
        self, view: ExportView, task: _Task, terms: list[dict[str, Any]]
    ) -> dict[str, Any]:
        readers: dict[str, Counter[str]] = defaultdict(Counter)
        for reading in task.readings:
            readers[reading.reader][reading.status] += 1
        summary: dict[str, Any] = {
            "id": task.id,
            "type": task.family,
            "annotations": len(task.readings),
            "readers": {reader: dict(counts) for reader, counts in readers.items()},
            "labels": [],
            "agreement": [],
            "humanAi": [],
            "corrections": [],
        }
        names = {str(t["id"]): str(t["name"]) for t in terms}
        members = [
            r for r in task.readings if r.kind == "member" and r.status in ("submitted", "accepted")
        ]
        sources = [r for r in task.readings if r.kind in ("processor", "dataset")]
        by_item: dict[tuple[str, str, int | None], dict[str, _Reading]] = defaultdict(dict)
        for reading in members:
            by_item[reading.item].setdefault(reading.reader, reading)

        if task.family in _CHOICE or task.family == "ygg.classification.multi":
            self._choices(task, terms, names, members, sources, by_item, summary)
        elif task.family == _NUMBER:
            self._numbers(members, sources, by_item, summary)
        elif task.family in _SHAPES:
            self._shapes(task, names, members, sources, summary)
        elif task.family == _LABELMAP:
            await self._masks(view, task, terms, names, members, sources, summary)
        summary["corrections"] = self._corrections(task)
        return summary

    # --- Choices and numbers ------------------------------------------------------------------

    def _choices(
        self,
        task: _Task,
        terms: list[dict[str, Any]],
        names: Mapping[str, str],
        members: list[_Reading],
        sources: list[_Reading],
        by_item: Mapping[tuple[str, str, int | None], Mapping[str, _Reading]],
        summary: dict[str, Any],
    ) -> None:
        counts: Counter[str] = Counter()
        for reading in members:
            answer = reading.answer
            for value in answer if isinstance(answer, tuple) else (answer,):
                if value is not None:
                    counts[str(value).lower() if isinstance(value, bool) else str(value)] += 1
        order = [str(t["id"]) for t in terms]
        summary["labels"] = [
            {"id": key, "name": names.get(key, key), "count": counts[key]}
            for key in [*order, *sorted(set(counts) - set(order))]
        ]
        if task.family == "ygg.classification.multi":
            return
        units = [
            [r.answer for r in readings.values() if r.answer is not None]
            for readings in by_item.values()
        ]
        units = [u for u in units if len(u) >= 2]
        level: Literal["nominal", "ordinal"] = (
            "ordinal" if task.family == "ygg.classification.ordinal" else "nominal"
        )
        rows = summary["agreement"]
        rows.append(_row("fleissKappa", m.fleiss_kappa(units), len(units)))
        rows.append(
            _row(
                "krippendorffAlpha",
                m.krippendorff_alpha(units, level, order if level == "ordinal" else None),
                len(units),
            )
        )
        rows.append(_row("meanCohenKappa", _pairwise_cohen(by_item), len(units)))
        agree = sum(1 for u in units if len(set(u)) == 1)
        rows.append(_row("allAgree", agree / len(units) if units else None, len(units)))
        for source, paired in _against(sources, by_item).items():
            same = [a.answer == b.answer for a, b in paired]
            summary["humanAi"].append(
                _source_row(
                    source, "equalShare", sum(same) / len(same) if same else None, len(same)
                )
            )
            summary["humanAi"].append(
                _source_row(
                    source,
                    "cohenKappa",
                    m.cohen_kappa([a.answer for a, _ in paired], [b.answer for _, b in paired]),
                    len(paired),
                )
            )

    def _numbers(
        self,
        members: list[_Reading],
        sources: list[_Reading],
        by_item: Mapping[tuple[str, str, int | None], Mapping[str, _Reading]],
        summary: dict[str, Any],
    ) -> None:
        values = [r.answer for r in members if isinstance(r.answer, float)]
        if values:
            summary["labels"] = [
                {
                    "id": "value",
                    "name": "value",
                    "count": len(values),
                    "size": sum(values) / len(values),
                }
            ]
        units = [
            [r.answer for r in readings.values() if isinstance(r.answer, float)]
            for readings in by_item.values()
        ]
        units = [u for u in units if len(u) >= 2]
        rows = summary["agreement"]
        rows.append(_row("krippendorffAlpha", m.krippendorff_alpha(units, "interval"), len(units)))
        rows.append(_row("icc1", m.icc_one_way(units), len(units)))
        complete = _complete_table(by_item)
        if complete is not None:
            result = m.icc(complete)
            rows.append(_row("icc2", result.icc2 if result else None, len(complete)))
            rows.append(_row("icc3", result.icc3 if result else None, len(complete)))
        for source, paired in _against(sources, by_item).items():
            differences = [
                abs(a.answer - b.answer)
                for a, b in paired
                if isinstance(a.answer, float) and isinstance(b.answer, float)
            ]
            summary["humanAi"].append(
                _source_row(
                    source,
                    "meanAbsoluteDifference",
                    sum(differences) / len(differences) if differences else None,
                    len(differences),
                )
            )

    # --- Shapes and masks ---------------------------------------------------------------------

    def _shapes(
        self,
        task: _Task,
        names: Mapping[str, str],
        members: list[_Reading],
        sources: list[_Reading],
        summary: dict[str, Any],
    ) -> None:
        counts: Counter[str] = Counter()
        areas: dict[str, list[float]] = defaultdict(list)
        for reading in members:
            if reading.answer is None:
                continue
            label, rings = reading.answer
            counts[label] += 1
            areas[label].append(max(0.0, _area(rings[0]) - sum(_area(r) for r in rings[1:])))
        summary["labels"] = [
            {
                "id": label,
                "name": names.get(label, label),
                "count": counts[label],
                "size": sum(areas[label]) / len(areas[label]) if areas[label] else None,
            }
            for label in [*names, *sorted(set(counts) - set(names))]
            if counts[label] or label in names
        ]

        def union_of(readings: Iterable[_Reading]) -> dict[str, list[Any]]:
            out: dict[str, list[Any]] = defaultdict(list)
            for reading in readings:
                if reading.answer is not None:
                    out[reading.answer[0]].append(reading.answer[1])
            return out

        # Per item, each reader's shapes by label (a reader draws several shapes of an item).
        mine: dict[tuple[str, str, int | None], dict[str, list[_Reading]]] = defaultdict(
            lambda: defaultdict(list)
        )
        for reading in members:
            mine[reading.item][reading.reader].append(reading)
        overlaps: dict[str, list[m.Overlap]] = defaultdict(list)
        items = 0
        for readers in mine.values():
            if len(readers) < 2:
                continue
            items += 1
            for first, second in itertools.combinations(sorted(readers), 2):
                for label, overlap in _shape_overlaps(
                    union_of(readers[first]), union_of(readers[second])
                ).items():
                    overlaps[label].append(overlap)
        _overlap_rows(summary["agreement"], overlaps, items, names)
        theirs: dict[str, dict[tuple[str, str, int | None], list[_Reading]]] = defaultdict(
            lambda: defaultdict(list)
        )
        for reading in sources:
            theirs[reading.reader][reading.item].append(reading)
        for source, items_of in theirs.items():
            compared: dict[str, list[m.Overlap]] = defaultdict(list)
            count = 0
            for item, readings in items_of.items():
                for member_readings in mine.get(item, {}).values():
                    count += 1
                    for label, overlap in _shape_overlaps(
                        union_of(readings), union_of(member_readings)
                    ).items():
                        compared[label].append(overlap)
            for row in _overlap_rows([], compared, count, names):
                summary["humanAi"].append({"source": source, **row})

    async def _masks(
        self,
        view: ExportView,
        task: _Task,
        terms: list[dict[str, Any]],
        names: Mapping[str, str],
        members: list[_Reading],
        sources: list[_Reading],
        summary: dict[str, Any],
    ) -> None:
        import numpy as np

        labels = [str(t["id"]) for t in terms]
        for reading in task.readings:
            if reading.mask is not None:
                labels += [label for _, label in reading.mask.segments if label not in labels]
        numbers = {label: n for n, label in enumerate(labels, 1)}
        sizes: Counter[str] = Counter()
        counts: Counter[str] = Counter()
        spacing: dict[str, float] = {}
        overlaps: dict[str, list[m.Overlap]] = defaultdict(list)
        compared: dict[str, dict[str, list[m.Overlap]]] = defaultdict(lambda: defaultdict(list))
        compared_items: Counter[str] = Counter()
        items = 0
        grouped: dict[tuple[str, str, int | None], list[_Reading]] = defaultdict(list)
        for reading in [*members, *sources]:
            if reading.mask is not None:
                grouped[reading.item].append(reading)
        for item, readings in grouped.items():
            arrays: dict[str, npt.NDArray[np.uint16]] = {}
            for reading in readings:
                array = await self._mask(view, reading, numbers)
                if array is not None:
                    arrays[reading.reader] = array
            geometry = self._geometry(view, item)
            voxel = (
                math.prod(geometry.spacing) if geometry is not None and item[0] == "series" else 1.0
            )
            people = sorted(r for r in arrays if _kind(r) == "member")
            for reader in people:
                found = np.bincount(arrays[reader].ravel(), minlength=len(labels) + 1)
                for label, n in numbers.items():
                    if found[n]:
                        counts[label] += 1
                        sizes[label] += int(found[n])
                        spacing[label] = voxel
            if len(people) >= 2:
                items += 1
                for first, second in itertools.combinations(people, 2):
                    for label, overlap in _mask_overlaps(
                        arrays[first], arrays[second], numbers
                    ).items():
                        overlaps[label].append(overlap)
            for source in (r for r in arrays if _kind(r) in ("processor", "dataset")):
                for person in people:
                    compared_items[source] += 1
                    for label, overlap in _mask_overlaps(
                        arrays[source], arrays[person], numbers
                    ).items():
                        compared[source][label].append(overlap)
            view.check()
        summary["labels"] = [
            {
                "id": label,
                "name": names.get(label, label),
                "count": counts[label],
                "size": (sizes[label] * spacing.get(label, 1.0) / counts[label])
                if counts[label]
                else None,
            }
            for label in labels
        ]
        _overlap_rows(summary["agreement"], overlaps, items, names)
        for source, by_label in compared.items():
            for row in _overlap_rows([], by_label, compared_items[source], names):
                summary["humanAi"].append({"source": source, **row})

    # --- Corrections ----------------------------------------------------------------------------

    def _corrections(self, task: _Task) -> list[dict[str, Any]]:
        groups: dict[str, list[tuple[_Reading, _Reading]]] = defaultdict(list)
        for reading in task.readings:
            if reading.kind != "member":
                continue
            for source_id in reading.derived_from:
                source = self.by_id.get(source_id)
                kind = source.kind if source is not None else "unknown"
                groups[kind].append((reading, source) if source is not None else (reading, reading))
        rows = []
        for kind, pairs in sorted(groups.items()):
            known = [(a, b) for a, b in pairs if a is not b]
            unchanged = sum(1 for a, b in known if a.answer is not None and a.answer == b.answer)
            dices = [
                m.dice(o)
                for a, b in known
                if task.family in _SHAPES and a.answer is not None and b.answer is not None
                for o in _shape_overlaps(
                    {a.answer[0]: [a.answer[1]]}, {b.answer[0]: [b.answer[1]]}
                ).values()
            ]
            rows.append(
                {
                    "from": kind,
                    "count": len(pairs),
                    "unchanged": unchanged,
                    "dice": m.mean_of(dices) if dices else None,
                }
            )
        return rows


_STATUSES = ("draft", "submitted", "proposal", "accepted", "rejected")


def _row(measure: str, value: float | None, items: int, label: str = "") -> dict[str, Any]:
    row: dict[str, Any] = {"measure": measure, "value": value, "items": items}
    if label:
        row["label"] = label
    return row


def _source_row(source: str, measure: str, value: float | None, items: int) -> dict[str, Any]:
    return {"source": source, **_row(measure, value, items)}


def _pairwise_cohen(
    by_item: Mapping[tuple[str, str, int | None], Mapping[str, _Reading]],
) -> float | None:
    readers = sorted({reader for readings in by_item.values() for reader in readings})
    kappas: list[float | None] = []
    for first, second in itertools.combinations(readers, 2):
        pairs = [
            (readings[first].answer, readings[second].answer)
            for readings in by_item.values()
            if first in readings
            and second in readings
            and readings[first].answer is not None
            and readings[second].answer is not None
        ]
        if len(pairs) >= 2:
            kappas.append(m.cohen_kappa([a for a, _ in pairs], [b for _, b in pairs]))
    return m.mean_of(kappas)


def _complete_table(
    by_item: Mapping[tuple[str, str, int | None], Mapping[str, _Reading]],
) -> list[list[float]] | None:
    """The numbers as items x readers when the same two or more members read every item."""
    rated = [r for r in by_item.values() if len(r) >= 2]
    if len(rated) < 2:
        return None
    readers = sorted(rated[0])
    if any(sorted(r) != readers for r in rated):
        return None
    table = [[r[reader].answer for reader in readers] for r in rated]
    return table if all(isinstance(v, float) for row in table for v in row) else None


def _against(
    sources: Iterable[_Reading],
    by_item: Mapping[tuple[str, str, int | None], Mapping[str, _Reading]],
) -> dict[str, list[tuple[_Reading, _Reading]]]:
    """Each source's annotations paired with every member's reading of the same item."""
    out: dict[str, list[tuple[_Reading, _Reading]]] = defaultdict(list)
    for source in sources:
        if source.answer is None:
            continue
        for member in by_item.get(source.item, {}).values():
            if member.answer is not None:
                out[source.reader].append((source, member))
    return out


def _shape_overlaps(
    first: Mapping[str, list[Any]], second: Mapping[str, list[Any]]
) -> dict[str, m.Overlap]:
    out: dict[str, m.Overlap] = {}
    for label in set(first) | set(second):
        a, b = first.get(label, []), second.get(label, [])
        box = _bounds([*a, *b])
        mask_a, mask_b = polygon_mask(a, box), polygon_mask(b, box)
        out[label] = m.Overlap(
            float(mask_a.sum()), float(mask_b.sum()), float((mask_a & mask_b).sum())
        )
    return out


def _mask_overlaps(first: Any, second: Any, numbers: Mapping[str, int]) -> dict[str, m.Overlap]:
    import numpy as np

    if first.shape != second.shape:
        return {}
    size = max(numbers.values(), default=0) + 1
    in_a = np.bincount(first.ravel(), minlength=size)
    in_b = np.bincount(second.ravel(), minlength=size)
    both = np.bincount(first[first == second].ravel(), minlength=size)
    return {
        label: m.Overlap(float(in_a[n]), float(in_b[n]), float(both[n]))
        for label, n in numbers.items()
        if in_a[n] or in_b[n]
    }


def _overlap_rows(
    rows: list[dict[str, Any]],
    overlaps: Mapping[str, list[m.Overlap]],
    items: int,
    names: Mapping[str, str],
) -> list[dict[str, Any]]:
    every: list[float | None] = []
    every_iou: list[float | None] = []
    for label in sorted(
        overlaps,
        key=lambda key: (key not in names, list(names).index(key) if key in names else 0, key),
    ):
        dices = [m.dice(o) for o in overlaps[label]]
        ious = [m.iou(o) for o in overlaps[label]]
        every += dices
        every_iou += ious
        rows.append(_row("dice", m.mean_of(dices), len(dices), label))
        rows.append(_row("iou", m.mean_of(ious), len(ious), label))
    rows.append(_row("dice", m.mean_of(every), items))
    rows.append(_row("iou", m.mean_of(every_iou), items))
    return rows


# --- The page and the methods paragraph -----------------------------------------------------

_MEASURES = {
    "fleissKappa": "Fleiss' kappa",
    "krippendorffAlpha": "Krippendorff's alpha",
    "meanCohenKappa": "Cohen's kappa (mean over pairs)",
    "cohenKappa": "Cohen's kappa",
    "allAgree": "items where all readers agree",
    "equalShare": "equal answers",
    "icc1": "ICC(1,1)",
    "icc2": "ICC(2,1)",
    "icc3": "ICC(3,1)",
    "dice": "Dice",
    "iou": "IoU",
    "meanAbsoluteDifference": "mean absolute difference",
}


def methods(report: Mapping[str, Any]) -> str:
    """A methods paragraph from the report's figures."""
    data = report["dataset"]
    parts = [
        f"The dataset comprised {data['patients']} patients, {data['studies']} studies, "
        f"{data['series']} series and {data['images']} images."
    ]
    for task in report["tasks"]:
        people = [r for r in task["readers"] if _kind(r) == "member"]
        if not people:
            continue
        text = (
            f'For the task "{task["name"]}", {len(people)} '
            f"{'reader' if len(people) == 1 else 'readers'} annotated the data."
        )
        measures = [
            f"{_MEASURES.get(row['measure'], row['measure'])} {row['value']:.3f}"
            for row in task["agreement"]
            if row["value"] is not None and "label" not in row
        ]
        if measures:
            items = max(row["items"] for row in task["agreement"])
            text += (
                f" Inter-reader agreement over {items} items read by two or more readers: "
                + ", ".join(measures)
                + "."
            )
        parts.append(text)
    parts.append(
        "Agreement measures follow Cohen (1960), Fleiss (1971), Krippendorff (2011) and Shrout "
        "and Fleiss (1979); statistics were computed with Yggdrasil's statistics report."
    )
    return " ".join(parts)


_STYLE = (
    "body{font:14px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:72rem;padding:0 1rem;"
    "color:#1f2a24;background:#fff}h1,h2,h3{line-height:1.2}table{border-collapse:collapse;"
    "margin:.5rem 0 1.5rem}th,td{border-bottom:1px solid #d8ddd9;padding:.25rem .75rem;"
    "text-align:left}td.n{text-align:right;font-variant-numeric:tabular-nums}"
    "@media (prefers-color-scheme:dark){body{background:#111714;color:#e6ece8}"
    "th,td{border-color:#2c3630}}"
)


def _table(header: Sequence[str], rows: Iterable[Sequence[Any]]) -> str:
    def cell(value: Any) -> str:
        if isinstance(value, float):
            return f'<td class="n">{value:.3f}</td>'
        if isinstance(value, int):
            return f'<td class="n">{value}</td>'
        return f"<td>{html.escape('' if value is None else str(value))}</td>"

    head = "".join(f"<th>{html.escape(h)}</th>" for h in header)
    body = "".join("<tr>" + "".join(cell(v) for v in row) + "</tr>" for row in rows)
    return f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"


def render_html(report: Mapping[str, Any]) -> str:
    title = html.escape(str(report["project"].get("title") or "Project"))
    data = report["dataset"]
    out = [
        "<!doctype html><html lang='en'><head><meta charset='utf-8'>",
        "<meta name='viewport' content='width=device-width,initial-scale=1'>",
        f"<title>{title}: statistics</title><style>{_STYLE}</style></head><body>",
        f"<h1>{title}: statistics</h1>",
        f"<p>Export {html.escape(report['export'])}, {html.escape(report['created'])}.</p>",
        "<h2>Dataset</h2>",
        _table(
            ["Patients", "Studies", "Series", "Images"],
            [[data["patients"], data["studies"], data["series"], data["images"]]],
        ),
    ]
    for task in report["tasks"]:
        out.append(f"<h2>{html.escape(task['name'])}</h2>")
        out.append(f"<p>{task['annotations']} annotations ({html.escape(task['type'])}).</p>")
        out.append("<h3>Readers</h3>")
        out.append(
            _table(
                ["Reader", "Kind", *_STATUSES],
                [
                    [reader, _kind(reader), *(counts.get(s, 0) for s in _STATUSES)]
                    for reader, counts in sorted(task["readers"].items())
                ],
            )
        )
        if task["labels"]:
            out.append("<h3>Labels</h3>")
            out.append(
                _table(
                    ["Label", "Count", "Mean size"],
                    [
                        [label["name"], label["count"], label.get("size")]
                        for label in task["labels"]
                    ],
                )
            )
        if task["agreement"]:
            out.append("<h3>Agreement between readers</h3>")
            out.append(
                _table(
                    ["Measure", "Label", "Value", "Items"],
                    [
                        [
                            _MEASURES.get(r["measure"], r["measure"]),
                            r.get("label", "all"),
                            r["value"],
                            r["items"],
                        ]
                        for r in task["agreement"]
                    ],
                )
            )
        if task["humanAi"]:
            out.append("<h3>Processors and imported datasets against readers</h3>")
            out.append(
                _table(
                    ["Source", "Measure", "Label", "Value", "Pairs"],
                    [
                        [
                            r["source"],
                            _MEASURES.get(r["measure"], r["measure"]),
                            r.get("label", "all"),
                            r["value"],
                            r["items"],
                        ]
                        for r in task["humanAi"]
                    ],
                )
            )
        if task["corrections"]:
            out.append("<h3>Corrections</h3>")
            out.append(
                _table(
                    ["Derived from", "Annotations", "Unchanged", "Dice with source"],
                    [
                        [r["from"], r["count"], r["unchanged"], r.get("dice")]
                        for r in task["corrections"]
                    ],
                )
            )
    out.append("<h2>Methods</h2>")
    out.append(f"<p>{html.escape(report['methods'])}</p>")
    if report["skipped"]:
        out.append("<h2>Left out</h2>")
        out.append(
            _table(
                ["Annotation", "Reason"],
                [[s["annotation"], s["reason"]] for s in report["skipped"]],
            )
        )
    out.append("</body></html>")
    return "".join(out)
