"""Importing existing annotations: a processor that posts a dataset's own annotation files.

A public dataset ships its images and, beside them, its annotations: segmentation masks,
polygons, boxes, per-case labels in a table, reports. Members upload the images (the web app or
``ygg upload``); this processor then reads the annotation files from a folder on the machine it
runs on and posts each one on the series, image or patient it belongs to, as any processor posts
its results (sealed to the epoch key, signed, a proposal unless the task auto-accepts). Nothing
is specific to a dataset: an **import plan** (JSON) says where each output's files are and how
their values map to the bound task's labels or options.

::

    {
      "root": "/data/my-dataset",
      "level": "patient",
      "modalities": ["ygg.volume@1"],
      "outputs": [
        {"id": "anatomy", "type": "ygg.segmentation.labelmap@1",
         "file": "labelsTr/{patient}.nii.gz", "labels": {"1": "liver", "2": "tumour"}},
        {"id": "report", "type": "ygg.value.text@1", "file": "reports/{patient}.txt"},
        {"id": "grade", "type": "ygg.classification.single@1",
         "table": "grades.csv", "key": "case", "column": "grade",
         "choices": {"1": "low", "2": "high"}}
      ]
    }

- **Where files are.** ``file`` is a path under ``root`` with placeholders: ``{patient}`` (the
  patient's pseudonym), ``{study}`` (the study's description) and ``{series}`` (the series'
  description: ``ygg upload --name-series`` keeps each file's name there). ``*`` and ``?`` match
  as in a shell. A target without a file gets nothing for that output (the job log counts them);
  ``"required": true`` fails the job instead.
- **Which target.** An output writes on the targets of its bound task's level. A labelmap of a
  volume goes on its series; one of a 2D picture, a polygon or a box on the picture (the
  series' one asset), on its level-0 pixels for a slide. When the file's path names no
  ``{series}`` and a patient or study holds several series, ``series`` (a ``{series}``-style
  pattern of the description, ``*`` allowed) picks the one.
- **Formats.**
  - ``ygg.segmentation.labelmap@1``: a NIfTI file (``.nii``, ``.nii.gz``) on the series'
    voxels, in any axis order (it is turned onto the series' geometry when the two differ only by
    axis order and direction; ``"geometry": "shape"`` trusts a file whose header is wrong but
    whose array has the series' shape), or a PNG mask of a picture. ``labels`` maps file values
    to label IDs; a value it does not list fails the job unless ``"ignore": [values]``.
  - ``ygg.geometry.polygon@1`` and ``ygg.geometry.box@1``: GeoJSON (a feature collection,
    QuPath's export among them) or a LabelMe JSON file. ``label`` is the property holding each
    shape's class (``"classification.name"`` for QuPath, ``"label"`` for LabelMe), and ``labels``
    maps classes to label IDs (``"*"`` for every other class). Coordinates are pixels whose
    corner is the origin (``"origin": "corner"``, these tools' convention) or pixel centres
    (``"center"``); ``offset`` ([x, y]) is added first, for shapes drawn on a crop.
  - Classifications, numbers and text from a table: ``table`` (CSV under ``root``), ``key`` (the
    column holding what ``match`` names, ``{patient}`` by default) and ``column``.
    ``choices`` (single, multiple choice) or ``levels`` (ordinal) map cells to option IDs;
    ``separator`` splits a multiple choice's cell; ``true``/``false`` list a boolean's cells.
  - ``ygg.value.text@1`` from a file: its text (UTF-8); several files matching are joined with
    ``join`` (refused without it).

The processor runs with :func:`~yggdrasil_processor.metadata_only`: it reads the series'
geometry and the pictures' sizes from their metadata and downloads no image.
``python -m yggdrasil_processor.importer descriptor plan.json`` prints the descriptor to
register for a plan; ``ygg-processor run yggdrasil_processor.importer:run`` with
``YGG_IMPORT_PLAN=plan.json`` runs it. Posting the same files twice posts them twice: start one
job per target.
"""

from __future__ import annotations

import csv
import fnmatch
import json
import os
import re
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .job import Asset, Entity, Job, metadata_only, pixel_grid
from .labelmap import Datatype, Geometry

LABELMAP = "ygg.segmentation.labelmap@1"
POLYGON = "ygg.geometry.polygon@1"
BOX = "ygg.geometry.box@1"
SINGLE = "ygg.classification.single@1"
MULTI = "ygg.classification.multi@1"
ORDINAL = "ygg.classification.ordinal@1"
BOOLEAN = "ygg.classification.boolean@1"
NUMBER = "ygg.value.number@1"
TEXT = "ygg.value.text@1"
TYPES = (LABELMAP, POLYGON, BOX, SINGLE, MULTI, ORDINAL, BOOLEAN, NUMBER, TEXT)
TABLE_TYPES = (SINGLE, MULTI, ORDINAL, BOOLEAN, NUMBER, TEXT)

_PLACEHOLDER = re.compile(r"\{(patient|study|series)\}")
# The placeholders a target of each level fills: itself and the levels under it.
KNOWN_PLACEHOLDERS = {
    "patient": ("patient", "study", "series"),
    "study": ("study", "series"),
    "series": ("series",),
}
_MAX_TEXT = 20000


class PlanError(ValueError):
    """An import plan that cannot be followed: the job fails with its message."""


@dataclass(frozen=True)
class Output:
    id: str
    type: str
    spec: Mapping[str, Any]

    @property
    def file(self) -> str | None:
        value = self.spec.get("file")
        return None if value is None else str(value)

    def mapping(self, name: str) -> dict[str, str]:
        value = self.spec.get(name) or {}
        if not isinstance(value, Mapping):
            raise PlanError(f"output {self.id!r}: {name} maps values to IDs")
        return {str(k): str(v) for k, v in value.items()}


@dataclass(frozen=True)
class Plan:
    root: Path
    level: str
    modalities: list[str]
    outputs: list[Output]
    name: str = "Annotation import"
    version: str = "1.0.0"
    description: str = ""
    tables: dict[str, list[dict[str, str]]] = field(default_factory=dict, compare=False)

    @classmethod
    def load(cls, path: Path) -> Plan:
        try:
            document = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise PlanError(f"cannot read the import plan {path}: {error}") from None
        return cls.parse(document, base=path.parent)

    @classmethod
    def parse(cls, document: Mapping[str, Any], base: Path = Path(".")) -> Plan:
        root = Path(str(document.get("root", ".")))
        level = str(document.get("level", "patient"))
        if level not in ("patient", "study", "series"):
            raise PlanError("level is patient, study or series")
        modalities = [str(m) for m in document.get("modalities") or []]
        if not modalities:
            raise PlanError("modalities lists the modality plugins whose series it reads")
        outputs: list[Output] = []
        for entry in document.get("outputs") or []:
            output = Output(str(entry.get("id", "")), str(entry.get("type", "")), dict(entry))
            if not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", output.id):
                raise PlanError(f"output ID {output.id!r} is not a local ID")
            if output.type not in TYPES:
                raise PlanError(f"output {output.id!r}: type {output.type!r} is not importable")
            if "table" in entry:
                if output.type not in TABLE_TYPES:
                    raise PlanError(
                        f"output {output.id!r}: a {output.type} is not read from a table"
                    )
                if "column" not in entry:
                    raise PlanError(f"output {output.id!r}: a table output names its column")
            elif output.file is None:
                raise PlanError(f"output {output.id!r} names a file or a table")
            if output.type == LABELMAP and not output.mapping("labels"):
                raise PlanError(f"output {output.id!r}: labels maps the file's values to label IDs")
            # A job's target holds itself and what is under it, never what is above: a
            # series-level job has no patient to name (its inputs are the series alone).
            known = KNOWN_PLACEHOLDERS[level]
            templates = [output.file] if "table" not in entry else []
            if "table" in entry:
                templates.append(str(entry.get("match", "{patient}")))
            for template in filter(None, templates):
                for name in _PLACEHOLDER.findall(template):
                    if name not in known:
                        raise PlanError(
                            f"output {output.id!r}: {{{name}}} has no value at level {level}"
                            f" (a {level} target knows {', '.join(f'{{{k}}}' for k in known)})"
                        )
            outputs.append(output)
        if not outputs:
            raise PlanError("the plan has no outputs")
        if len({o.id for o in outputs}) != len(outputs):
            raise PlanError("output IDs are unique")
        return cls(
            root if root.is_absolute() else (base / root).resolve(),
            level,
            modalities,
            outputs,
            str(document.get("name", "Annotation import")),
            str(document.get("version", "1.0.0")),
            str(document.get("description", "")),
        )

    def descriptor(self) -> dict[str, Any]:
        """The processor descriptor to register for this plan."""
        slug = re.sub(r"[^a-z0-9]+", "-", self.name.lower()).strip("-") or "import"
        return {
            "id": f"ygg.import.{slug}"[:64],
            "version": self.version,
            "name": self.name[:100],
            "description": self.description
            or "Posts a dataset's own annotation files: masks, shapes, labels and reports.",
            "inputs": {"level": self.level, "modalities": self.modalities},
            "outputs": [{"id": o.id, "type": o.type} for o in self.outputs],
            "triggers": ["manual"],
            "access": "per-job",
        }

    def table(self, name: str) -> list[dict[str, str]]:
        rows = self.tables.get(name)
        if rows is None:
            path = self.root / name
            try:
                with path.open(newline="", encoding="utf-8-sig") as handle:
                    rows = [dict(row) for row in csv.DictReader(handle)]
            except OSError as error:
                raise PlanError(f"cannot read the table {name}: {error}") from None
            self.tables[name] = rows
        return rows


# --- Where files are -----------------------------------------------------------------------


@dataclass(frozen=True)
class Place:
    """What a target's placeholders stand for."""

    patient: str | None = None
    study: str | None = None
    series: str | None = None

    def fill(self, template: str) -> str:
        def value(match: re.Match[str]) -> str:
            found = getattr(self, match.group(1))
            if found is None:
                raise PlanError(f"{{{match.group(1)}}} has no value for this target")
            # A value is a literal part of the path: never a pattern, never a folder.
            if "/" in found or "\\" in found or found in ("", ".", ".."):
                raise PlanError(f"{{{match.group(1)}}} {found!r} cannot name a file")
            return glob_escape(found)

        return _PLACEHOLDER.sub(value, template)


def glob_escape(value: str) -> str:
    return re.sub(r"([*?\[])", r"[\1]", value)


def files(root: Path, template: str, place: Place) -> list[Path]:
    """The files under ``root`` the template names for this place, sorted; never outside root."""
    pattern = place.fill(template)
    found = sorted(root.glob(pattern)) if any(c in pattern for c in "*?[") else [root / pattern]
    base = root.resolve()
    kept: list[Path] = []
    for path in found:
        if not path.is_file():
            continue
        if not path.resolve().is_relative_to(base):
            raise PlanError(f"{pattern} leaves the plan's root")
        kept.append(path)
    return kept


def describe(entity: Entity) -> str | None:
    if entity.kind == "patient":
        value = entity.meta.get("pseudonym")
    else:
        value = entity.meta.get("description")
    return None if value is None else str(value)


# --- Values --------------------------------------------------------------------------------


def lookup(path: Mapping[str, Any], dotted: str) -> Any:
    value: Any = path
    for part in dotted.split("."):
        if not isinstance(value, Mapping):
            return None
        value = value.get(part)
    return value


def mapped(output: Output, name: str, value: str) -> str | None:
    table = output.mapping(name)
    if value in table:
        return table[value]
    if "*" in table:
        return table["*"]
    ignored = {str(v) for v in output.spec.get("ignore") or []}
    if value in ignored:
        return None
    raise PlanError(f"output {output.id!r}: {value!r} is not in its {name}")


# --- Labelmaps -----------------------------------------------------------------------------


def volume_mask(path: Path, geometry: Geometry, trust_shape: bool) -> Any:
    """The integer voxels of a NIfTI mask on ``geometry``: as stored when it lies on it, turned
    when it differs from it by axis order and direction only (the same voxels, another index
    order), or (``trust_shape``) as stored when its array has the geometry's shape whatever its
    header says."""
    import nibabel
    import numpy as np

    from .volumes import _image_geometry, _volume_shape

    image: Any = nibabel.load(str(path))  # type: ignore[attr-defined,unused-ignore]
    shape = _volume_shape(tuple(int(n) for n in image.shape))
    data = np.asanyarray(image.dataobj)
    data = data.reshape(shape) if data.ndim != 3 else data
    if trust_shape or (
        shape == geometry.dimensions and geometry.same_as(_image_geometry(image, shape))
    ):
        if shape != geometry.dimensions:
            raise PlanError(f"{path.name} has shape {shape}, the series {geometry.dimensions}")
        return data
    source = _image_geometry(image, shape)
    # Source index -> target index: a signed permutation with a whole-voxel offset.
    transform = np.linalg.inv(_lps_affine(geometry)) @ _lps_affine(source)
    linear = np.round(transform[:3, :3], 3)
    axes: list[tuple[int, int]] = []
    for row in linear:
        nonzero = [(a, float(v)) for a, v in enumerate(row) if abs(v) > 1e-3]
        if len(nonzero) != 1 or abs(abs(nonzero[0][1]) - 1) > 1e-3:
            raise PlanError(f"{path.name} is not on the series' voxels (not a reorientation)")
        axes.append((nonzero[0][0], 1 if nonzero[0][1] > 0 else -1))
    if sorted(a for a, _ in axes) != [0, 1, 2]:
        raise PlanError(f"{path.name} is not on the series' voxels (not a reorientation)")
    turned = np.transpose(data, [a for a, _ in axes])
    if tuple(turned.shape) != geometry.dimensions:
        raise PlanError(f"{path.name} does not cover the series' voxels")
    for target, (_, sign) in enumerate(axes):
        # Source voxel 0 lands on target 0 (kept) or on the last voxel (flipped).
        expected = 0 if sign > 0 else geometry.dimensions[target] - 1
        if abs(transform[target, 3] - expected) > 0.01:
            raise PlanError(f"{path.name} is shifted from the series' voxels")
        if sign < 0:
            turned = np.flip(turned, axis=target)
    return turned


def _lps_affine(geometry: Geometry) -> Any:
    import numpy as np

    affine = np.eye(4)
    for axis in range(3):
        affine[:3, axis] = np.array(geometry.direction[axis]) * geometry.spacing[axis]
    affine[:3, 3] = geometry.origin
    return affine


def picture_mask(path: Path, width: int, height: int) -> Any:
    """A PNG (or other picture) mask as a ``[x, y, 1]`` array on a picture's pixel grid."""
    import numpy as np

    try:
        from PIL import Image
    except ImportError:  # pragma: no cover (the import extra installs it)
        raise PlanError("reading picture masks needs pillow (the import extra)") from None
    with Image.open(path) as opened:
        picture: Any = opened
        if picture.mode not in ("1", "L", "P", "I", "I;16"):
            picture = picture.convert("L")
        data = np.asarray(picture)
    if data.shape != (height, width):
        raise PlanError(
            f"{path.name} is {data.shape[1]}x{data.shape[0]}, the picture {width}x{height}"
        )
    return data.T[:, :, None]


def labelmap_values(output: Output, data: Any) -> tuple[Any, dict[int, str]]:
    """The mask with its values renumbered 1… by label, and the segments."""
    import numpy as np

    labels = output.mapping("labels")
    ignored = {int(v) for v in output.spec.get("ignore") or []}
    present = [int(v) for v in np.unique(data) if int(v) != 0]
    unknown = [v for v in present if str(v) not in labels and v not in ignored]
    if unknown:
        raise PlanError(f"output {output.id!r}: values {unknown} are not in its labels")
    order = sorted({label for label in labels.values()})
    value_of = {label: index + 1 for index, label in enumerate(order)}
    dtype = np.uint8 if len(order) < 256 else np.uint16
    result = np.zeros(data.shape, dtype=dtype)
    for value in present:
        label = labels.get(str(value))
        if label is not None:
            result[data == value] = value_of[label]
    used = {value_of[labels[str(v)]] for v in present if str(v) in labels}
    return result, {v: label for label, v in value_of.items() if v in used}


# --- Shapes --------------------------------------------------------------------------------


@dataclass(frozen=True)
class Shape:
    kind: str
    """``polygon`` or ``box``."""
    rings: list[list[tuple[float, float]]]
    cls: str


def read_shapes(path: Path, output: Output) -> list[Shape]:
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise PlanError(f"{path.name} is not JSON: {error}") from None
    prop = str(output.spec.get("label", "label"))
    shapes: list[Shape] = []
    if isinstance(document, Mapping) and "shapes" in document:  # LabelMe
        for item in document.get("shapes") or []:
            points = [(float(x), float(y)) for x, y in item.get("points") or []]
            cls = str(lookup(item, prop) or "")
            kind = str(item.get("shape_type") or "polygon")
            if kind == "rectangle" and len(points) == 2:
                shapes.append(Shape("box", [points], cls))
            elif kind == "polygon" and len(points) >= 3:
                shapes.append(Shape("polygon", [points], cls))
        return shapes
    features: list[Any]
    if isinstance(document, list):
        features = document
    elif isinstance(document, Mapping) and document.get("type") == "FeatureCollection":
        features = list(document.get("features") or [])
    elif isinstance(document, Mapping) and document.get("type") == "Feature":
        features = [document]
    else:
        raise PlanError(f"{path.name} is neither GeoJSON nor LabelMe")
    for feature in features:
        geometry = feature.get("geometry") or {}
        properties = feature.get("properties") or {}
        found = lookup(properties, prop)
        if isinstance(found, Mapping):  # QuPath's classification object when label names it
            found = found.get("name")
        cls = "" if found is None else str(found)
        polygons = (
            [geometry.get("coordinates")]
            if geometry.get("type") == "Polygon"
            else list(geometry.get("coordinates") or [])
            if geometry.get("type") == "MultiPolygon"
            else []
        )
        for polygon in polygons:
            rings = [[(float(p[0]), float(p[1])) for p in ring] for ring in polygon or []]
            if rings and len(rings[0]) >= 3:
                shapes.append(Shape("polygon", rings, cls))
    return shapes


def selector_geometry(shape: Shape, output: Output) -> dict[str, Any]:
    dx, dy = (float(v) for v in output.spec.get("offset") or (0, 0))
    shift = 0.5 if str(output.spec.get("origin", "corner")) == "corner" else 0.0

    def at(point: tuple[float, float]) -> list[float]:
        return [round(point[0] + dx - shift, 3), round(point[1] + dy - shift, 3)]

    if output.type == BOX:
        xs = [p[0] for ring in shape.rings for p in ring]
        ys = [p[1] for ring in shape.rings for p in ring]
        return {"type": "Box", "min": at((min(xs), min(ys))), "max": at((max(xs), max(ys)))}
    if shape.kind == "box":
        (x0, y0), (x1, y1) = shape.rings[0][:2]
        ring = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        rings = [ring]
    else:
        rings = shape.rings
    closed: list[list[list[float]]] = []
    for ring in rings:
        points = [at(p) for p in ring]
        if points[0] != points[-1]:
            points.append(points[0])
        if len(points) < 4:
            continue
        closed.append(points)
    if not closed:
        raise PlanError("a polygon has fewer than three distinct points")
    return {"type": "Polygon", "coordinates": closed}


# --- Targets -------------------------------------------------------------------------------


def series_under(job: Job, entity: Entity) -> list[Entity]:
    if entity.kind == "series":
        return [entity]
    found: list[Entity] = []
    for child in entity.children:
        found.extend(series_under(job, child))
    return found


def place_of(job: Job, entity: Entity) -> Place:
    chain: dict[str, str | None] = {}
    at: Entity | None = entity
    while at is not None:
        chain[at.kind] = describe(at)
        at = job.entities.get(at.parent) if at.parent else None
    return Place(chain.get("patient"), chain.get("study"), chain.get("series"))


def picture_of(series: Entity, slides: bool = False) -> Asset:
    """The one picture (or, with ``slides``, whole-slide image) of a 2D series."""
    pictures = [
        a for a in series.assets if pixel_grid(a.meta) is not None or (slides and is_slide(a))
    ]
    if len(pictures) != 1:
        raise PlanError(f"series {series.id} holds {len(pictures)} pictures, not one")
    return pictures[0]


def is_slide(asset: Asset) -> bool:
    return bool(asset.meta and asset.meta.get("slide"))


def task_level(job: Job, output: Output) -> str:
    return str(job.task(output.id).get("level", "series"))


def chosen_series(job: Job, output: Output, top: Entity) -> list[Entity]:
    """The series of ``top`` an output writes on."""
    candidates = series_under(job, top)
    pattern = output.spec.get("series")
    if pattern is not None:
        candidates = [s for s in candidates if fnmatch.fnmatchcase(describe(s) or "", str(pattern))]
    return candidates


def entity_of_level(job: Job, top: Entity, level: str) -> list[Entity]:
    if level == top.kind:
        return [top]
    order = ["patient", "study", "series"]
    if order.index(level) < order.index(top.kind):
        # A patient-level output in a study-level job: the study's patient.
        at: Entity | None = top
        while at is not None and at.kind != level:
            at = job.entities.get(at.parent) if at.parent else None
        return [at] if at is not None else []
    found: list[Entity] = []

    def walk(entity: Entity) -> None:
        if entity.kind == level:
            found.append(entity)
            return
        for child in entity.children:
            walk(child)

    walk(top)
    return found


# --- The processor -------------------------------------------------------------------------


@dataclass
class Counts:
    posted: int = 0
    missing: int = 0
    targets: list[str] = field(default_factory=list)


def _import_labelmap(job: Job, plan: Plan, output: Output, top: Entity, counts: Counts) -> None:
    from .labelmap import write_labelmap

    template = output.file or ""
    for series in chosen_series(job, output, top):
        place = place_of(job, series)
        found = files(plan.root, template, place)
        if not found:
            counts.missing += 1
            continue
        if len(found) > 1:
            raise PlanError(f"output {output.id!r}: {len(found)} files for one series")
        (path,) = found
        geometry = series.geometry
        if geometry is not None:
            data = volume_mask(path, geometry, output.spec.get("geometry") == "shape")
            values, segments = labelmap_values(output, data)
            if not segments:
                counts.missing += 1
                continue
            datatype: Datatype = "uint16" if values.dtype.itemsize == 2 else "uint8"
            mask = job.work_dir / f"{output.id}-{series.id}.nii.gz"
            mask.write_bytes(
                write_labelmap(
                    geometry, values.astype(f"<u{values.dtype.itemsize}").tobytes("F"), datatype
                )
            )
            job.add_labelmap(output.id, series, mask, segments)
        else:
            picture = picture_of(series)
            grid = pixel_grid(picture.meta)
            if grid is None:  # pragma: no cover (picture_of keeps pictures only)
                raise PlanError(f"series {series.id} holds no picture")
            width, height, _ = grid.dimensions
            data = picture_mask(path, width, height)
            values, segments = labelmap_values(output, data)
            if not segments:
                counts.missing += 1
                continue
            datatype = "uint16" if values.dtype.itemsize == 2 else "uint8"
            mask = job.work_dir / f"{output.id}-{picture.id}.nii.gz"
            mask.write_bytes(
                write_labelmap(
                    grid, values.astype(f"<u{values.dtype.itemsize}").tobytes("F"), datatype
                )
            )
            job.add_labelmap(output.id, picture, mask, segments)
        counts.posted += 1


def _import_shapes(job: Job, plan: Plan, output: Output, top: Entity, counts: Counts) -> None:
    task = job.task(output.id)
    known = {label.get("id") for label in task.get("config", {}).get("labels", [])}
    for series in chosen_series(job, output, top):
        place = place_of(job, series)
        found = files(plan.root, output.file or "", place)
        if not found:
            counts.missing += 1
            continue
        picture = picture_of(series, slides=True)
        space = "slide" if is_slide(picture) else "pixel"
        posted = 0
        for path in found:
            for shape in read_shapes(path, output):
                label = mapped(output, "labels", shape.cls)
                if label is None:
                    continue
                if label not in known:
                    raise PlanError(f"task {task['id']!r} has no label {label!r}")
                selector = {"space": space, "geometry": selector_geometry(shape, output)}
                job.add_annotation(output.id, picture, {"label": label}, selector=selector)
                posted += 1
        counts.posted += posted
        job.check()


def _cell_body(output: Output, cell: str) -> dict[str, Any] | None:
    cell = cell.strip()
    if cell == "":
        return None
    if output.type == SINGLE:
        choice = mapped(output, "choices", cell)
        return None if choice is None else {"choice": choice}
    if output.type == ORDINAL:
        level = mapped(output, "levels", cell)
        return None if level is None else {"level": level}
    if output.type == MULTI:
        separator = output.spec.get("separator")
        parts = [p.strip() for p in (cell.split(str(separator)) if separator else [cell])]
        choices = [c for c in (mapped(output, "choices", p) for p in parts if p) if c is not None]
        return {"choices": sorted(set(choices))}
    if output.type == BOOLEAN:
        true = {str(v) for v in output.spec.get("true") or ["1", "true", "yes"]}
        false = {str(v) for v in output.spec.get("false") or ["0", "false", "no"]}
        if cell.lower() in {t.lower() for t in true}:
            return {"value": True}
        if cell.lower() in {f.lower() for f in false}:
            return {"value": False}
        raise PlanError(f"output {output.id!r}: {cell!r} is neither true nor false")
    if output.type == NUMBER:
        try:
            return {"value": float(cell)}
        except ValueError:
            raise PlanError(f"output {output.id!r}: {cell!r} is not a number") from None
    if len(cell) > _MAX_TEXT:
        raise PlanError(f"output {output.id!r}: a text is longer than {_MAX_TEXT} characters")
    return {"text": cell}


def _import_table(job: Job, plan: Plan, output: Output, entity: Entity, counts: Counts) -> None:
    rows = plan.table(str(output.spec["table"]))
    key = str(output.spec.get("key") or "")
    match = Place.fill(place_of(job, entity), str(output.spec.get("match", "{patient}")))
    match = re.sub(r"\[(.)\]", r"\1", match)  # unescaped: compared, not globbed
    found = [row for row in rows if (row.get(key) or "").strip() == match]
    if not found:
        counts.missing += 1
        return
    if len(found) > 1:
        raise PlanError(f"output {output.id!r}: {len(found)} rows of {key} {match!r}")
    column = str(output.spec["column"])
    if column not in found[0]:
        raise PlanError(f"output {output.id!r}: the table has no column {column!r}")
    body = _cell_body(output, found[0][column] or "")
    if body is None:
        counts.missing += 1
        return
    job.add_annotation(output.id, entity, body)
    counts.posted += 1


def _import_text(job: Job, plan: Plan, output: Output, entity: Entity, counts: Counts) -> None:
    found = files(plan.root, output.file or "", place_of(job, entity))
    if not found:
        counts.missing += 1
        return
    if len(found) > 1 and "join" not in output.spec:
        raise PlanError(f"output {output.id!r}: {len(found)} files and no join")
    text = (
        str(output.spec.get("join", ""))
        .join(p.read_text(encoding="utf-8-sig").strip() for p in found)
        .strip()
    )
    if not text:
        counts.missing += 1
        return
    if len(text) > _MAX_TEXT:
        raise PlanError(f"output {output.id!r}: {found[0].name} is over {_MAX_TEXT} characters")
    job.add_annotation(output.id, entity, {"text": text})
    counts.posted += 1


def import_annotations(job: Job, plan: Plan) -> dict[str, Counts]:
    """Posts every output of the plan on the job's targets; returns what each posted."""
    declared = {o.get("id") for o in job.descriptor.get("outputs", [])}
    result: dict[str, Counts] = {}
    for output in plan.outputs:
        if output.id not in declared:
            raise PlanError(f"output {output.id!r} is not in the registered descriptor")
        if output.id not in job.output_tasks:
            job.log(f"{output.id}: bound to no task in this project; skipped", "warning")
            continue
        counts = result.setdefault(output.id, Counts())
        level = task_level(job, output)
        for top in job.targets_as(plan.level):  # type: ignore[arg-type]
            job.check()
            if output.type == LABELMAP:
                _import_labelmap(job, plan, output, top, counts)
            elif output.type in (POLYGON, BOX):
                _import_shapes(job, plan, output, top, counts)
            else:
                targets = (
                    chosen_series(job, output, top)
                    if level in ("series", "asset")
                    else entity_of_level(job, top, level)
                )
                for entity in targets:
                    if "table" in output.spec:
                        _import_table(job, plan, output, entity, counts)
                    else:
                        _import_text(job, plan, output, entity, counts)
            if output.spec.get("required") and counts.missing:
                raise PlanError(f"output {output.id!r}: no file for a target")
    return result


@metadata_only
def run(job: Job) -> None:
    """The importer as a processor function: the plan is the file ``YGG_IMPORT_PLAN`` names."""
    location = os.environ.get("YGG_IMPORT_PLAN")
    if not location:
        raise PlanError("YGG_IMPORT_PLAN names the import plan")
    plan = Plan.load(Path(location))
    result = import_annotations(job, plan)
    for output, counts in result.items():
        job.log(f"{output}: {counts.posted} posted, {counts.missing} targets without")
    job.log("import done", progress=1.0)


def main(argv: Sequence[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) != 2 or args[0] != "descriptor":
        print("usage: python -m yggdrasil_processor.importer descriptor plan.json", file=sys.stderr)
        return 2
    try:
        plan = Plan.load(Path(args[1]))
    except PlanError as error:
        print(error, file=sys.stderr)
        return 2
    print(json.dumps(plan.descriptor(), indent=2))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
