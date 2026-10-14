"""COCO object detection and segmentation files (``specs/export/native-v1.md`` §11.7).

``coco/<task>.json`` per shape or labelmap task on 2D images (pictures and single-frame DICOM
images, annotated on their pixels): ``images`` name each image's file in the native layout
(``file_name`` relative to the archive's root, so the archive's root is the image directory),
``categories`` the task's selected labels numbered 1 to n, and ``annotations`` each shape as a
polygon (boxes, polygons, freehand outlines and oriented boxes; ellipses as 64-point polygons)
with its ``bbox`` and ``area``, and each label of a mask as an uncompressed RLE. Coordinates are
COCO's: ``[0, 0]`` is the top-left corner of the top-left pixel (Yggdrasil's pixel coordinates
plus one half). Every reader's annotation is listed (``ygg_reader``, ``ygg_status``,
``ygg_annotation``). Points and lines, video frames and other spaces are not COCO objects and
are listed in the report.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, ClassVar

from ...labelmap import Geometry
from ..native import dumps
from ..plugins import AnnotationInfo, AssetInfo, Exporter, ExportView, Output
from .common import LabelmapUse, Report, labelmap_error, mask_array, numbering

__all__ = ["CocoExporter", "rle"]

COCO = "coco"
_SHAPES = frozenset(
    {
        "ygg.geometry.box",
        "ygg.geometry.polygon",
        "ygg.geometry.freehand",
        "ygg.geometry.ellipse",
        "ygg.geometry.oriented-box",
    }
)


@dataclass(frozen=True)
class _Shape:
    id: str
    task: str
    asset: str
    geometry: Mapping[str, Any]
    label: str | None
    reader: str
    status: str


def rle(mask: Any) -> dict[str, Any]:
    """A binary ``[row, column]`` mask as COCO's uncompressed RLE (column-major runs, starting
    with zeros)."""
    import numpy as np

    flat = np.asarray(mask, dtype=bool).ravel(order="F")
    changes = np.flatnonzero(np.diff(flat.astype(np.int8))) + 1
    bounds = np.concatenate(([0], changes, [flat.size]))
    counts = np.diff(bounds).tolist()
    if flat.size and flat[0]:
        counts = [0, *counts]
    return {"counts": [int(c) for c in counts], "size": [int(mask.shape[0]), int(mask.shape[1])]}


def _polygon(geometry: Mapping[str, Any]) -> list[list[float]] | None:
    """The outline of a 2D shape (pixel-centre coordinates), or None."""
    kind = geometry.get("type")
    if kind == "Box":
        (x0, y0), (x1, y1) = geometry["min"], geometry["max"]
        return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    if kind == "Polygon":
        ring = [list(p) for p in geometry["coordinates"][0]]
        return ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
    centre = geometry.get("center")
    axes = geometry.get("axes")
    if kind in ("Ellipse", "OrientedBox") and centre and axes and len(axes) == 2:
        (cx, cy), (ax, ay), (bx, by) = centre, axes[0], axes[1]
        if kind == "OrientedBox":
            return [
                [cx + s * ax + t * bx, cy + s * ay + t * by]
                for s, t in ((1, 1), (-1, 1), (-1, -1), (1, -1))
            ]
        return [
            [cx + math.cos(a) * ax + math.sin(a) * bx, cy + math.cos(a) * ay + math.sin(a) * by]
            for a in (2 * math.pi * n / 64 for n in range(64))
        ]
    return None


def _area(points: Sequence[Sequence[float]]) -> float:
    total = 0.0
    for (x0, y0), (x1, y1) in zip(points, [*points[1:], points[0]], strict=True):
        total += x0 * y1 - x1 * y0
    return abs(total) / 2


class CocoExporter(Exporter):
    """COCO files of 2D shapes and masks."""

    formats: ClassVar[tuple[str, ...]] = (COCO,)

    @classmethod
    def missing(cls) -> str | None:
        try:
            import numpy  # noqa: F401
        except ImportError:
            return "numpy: install yggdrasil-processor[export,formats]"
        return None

    def __init__(self, formats: frozenset[str]) -> None:
        super().__init__(formats)
        self.shapes: list[_Shape] = []
        self.labelmaps: list[LabelmapUse] = []
        self.targets: set[str] = set()
        self.masks: set[str] = set()
        self.images: dict[str, AssetInfo] = {}
        self.report = Report(COCO)

    def annotation(self, view: ExportView, annotation: AnnotationInfo) -> None:
        kind, target = annotation.target
        family = annotation.family
        if family not in _SHAPES and family != "ygg.segmentation.labelmap":
            if family.startswith("ygg.geometry."):
                self.report.skip(
                    "annotation", annotation.id, "points and lines are not COCO objects"
                )
            return
        selector = annotation.selector or {}
        if kind != "asset" or selector.get("space") != "pixel":
            self.report.skip("annotation", annotation.id, "not on the pixels of a 2D image")
            return
        if annotation.envelope.get("frame") or selector.get("frame"):
            self.report.skip("annotation", annotation.id, "frames of videos are not COCO images")
            return
        if family == "ygg.segmentation.labelmap":
            use = LabelmapUse.of(annotation)
            if use is None:
                return
            self.labelmaps.append(use)
            self.masks.add(use.mask)
        else:
            geometry = selector.get("geometry")
            if not isinstance(geometry, Mapping):
                return
            label = annotation.body.get("label")
            self.shapes.append(
                _Shape(
                    annotation.id,
                    annotation.task,
                    target,
                    geometry,
                    label if isinstance(label, str) else None,
                    annotation.reader,
                    annotation.status,
                )
            )
        self.targets.add(target)

    def asset(self, view: ExportView, asset: AssetInfo) -> bool:
        if asset.derived:
            return asset.id in self.masks
        if asset.id in self.targets:
            self.images[asset.id] = asset
        return False

    @staticmethod
    def size(asset: AssetInfo) -> tuple[int, int] | None:
        meta = asset.meta or {}
        image = meta.get("image")
        if isinstance(image, Mapping) and image.get("width") and image.get("height"):
            return int(image["width"]), int(image["height"])
        dicom = meta.get("dicom")
        single = isinstance(dicom, Mapping) and int(dicom.get("frames", 1) or 1) == 1
        if single and isinstance(dicom, Mapping) and dicom.get("columns") and dicom.get("rows"):
            return int(dicom["columns"]), int(dicom["rows"])
        return None

    async def write(self, view: ExportView, out: Output) -> None:
        tasks = sorted({s.task for s in self.shapes} | {u.task for u in self.labelmaps})
        for task in tasks:
            await self.write_task(view, out, task)
            view.check()
        await self.report.write(out)

    async def write_task(self, view: ExportView, out: Output, task: str) -> None:
        shapes = sorted((s for s in self.shapes if s.task == task), key=lambda s: s.id)
        uses = sorted((u for u in self.labelmaps if u.task == task), key=lambda u: u.id)
        selected = view.selected_labels(task)
        terms = [t for t in view.terms(task, "labels") if selected is None or t["id"] in selected]
        if not terms and uses:
            terms = [{"id": i, "name": n} for i, n in numbering(view, task, uses).labels]
        category = {str(t["id"]): n for n, t in enumerate(terms, 1)}
        task_name = str(view.text(view.task(task).get("name")) or task)
        images: dict[str, dict[str, Any]] = {}
        annotations: list[dict[str, Any]] = []

        def image_id(asset_id: str) -> int | None:
            if asset_id in images:
                return int(images[asset_id]["id"])
            asset = self.images.get(asset_id)
            size = self.size(asset) if asset is not None else None
            if asset is None or size is None:
                return None
            images[asset_id] = {
                "id": len(images) + 1,
                "file_name": asset.path,
                "width": size[0],
                "height": size[1],
                "license": 1,
                "ygg_asset": asset_id,
            }
            return len(images)

        def extra(annotation_id: str, reader: str, status: str) -> dict[str, Any]:
            return {
                "iscrowd": 0,
                "ygg_annotation": annotation_id,
                "ygg_reader": reader,
                "ygg_status": status,
            }

        for shape in shapes:
            number = category.get(shape.label or "")
            if number is None:
                continue
            outline = _polygon(shape.geometry)
            image = image_id(shape.asset)
            if outline is None or image is None:
                self.report.skip("annotation", shape.id, "not a 2D outline on a still image")
                continue
            points = [[x + 0.5, y + 0.5] for x, y in outline]
            xs, ys = [p[0] for p in points], [p[1] for p in points]
            annotations.append(
                {
                    "id": len(annotations) + 1,
                    "image_id": image,
                    "category_id": number,
                    "segmentation": [[round(v, 4) for p in points for v in p]],
                    "area": round(_area(points), 4),
                    "bbox": [
                        round(min(xs), 4),
                        round(min(ys), 4),
                        round(max(xs) - min(xs), 4),
                        round(max(ys) - min(ys), 4),
                    ],
                    **extra(shape.id, shape.reader, shape.status),
                }
            )
            self.report.written += 1
        for use in uses:
            _, asset_id = use.target
            image = image_id(asset_id)
            if image is None:
                self.report.skip("annotation", use.id, "not a mask of a still image")
                continue
            width, height = images[asset_id]["width"], images[asset_id]["height"]
            values = {v: category[label] for v, label in use.segments if label in category}
            try:
                plaintext = await view.read(use.mask)
                found = await view.run(self.mask_objects, plaintext, width, height, values)
            except Exception as error:  # the mask reader raises many types
                self.report.skip("annotation", use.id, labelmap_error(error))
                continue
            for number, segmentation, area, bbox in found:
                annotations.append(
                    {
                        "id": len(annotations) + 1,
                        "image_id": image,
                        "category_id": number,
                        "segmentation": segmentation,
                        "area": area,
                        "bbox": bbox,
                        **extra(use.id, use.reader, use.status),
                    }
                )
            self.report.written += 1
        licence = view.params.licence or {}
        document = {
            "info": {
                "description": f"{view.project.get('title')}: {task_name}",
                "version": view.export_id,
                "year": view.created.year,
                "contributor": "Yggdrasil by AImageLab",
                "date_created": view.created.isoformat(),
            },
            "licenses": [
                {
                    "id": 1,
                    "name": str(licence.get("name") or ""),
                    "url": str(licence.get("url") or ""),
                }
            ],
            "images": sorted(images.values(), key=lambda i: int(i["id"])),
            "annotations": annotations,
            "categories": [
                {"id": n, "name": str(t["name"]), "supercategory": task_name, "ygg_label": t["id"]}
                for n, t in enumerate(terms, 1)
            ],
        }
        await out.add(f"{COCO}/{task}.json", dumps(document))

    @staticmethod
    def mask_objects(
        plaintext: bytes, width: int, height: int, values: Mapping[int, int]
    ) -> list[tuple[int, dict[str, Any], int, list[int]]]:
        import numpy as np

        array = mask_array(plaintext, Geometry.pixel(width, height), values)[0]
        out = []
        for number in sorted(set(values.values())):
            binary = array == number
            area = int(binary.sum())
            if area == 0:
                continue
            rows = np.flatnonzero(binary.any(axis=1))
            columns = np.flatnonzero(binary.any(axis=0))
            bbox = [
                int(columns[0]),
                int(rows[0]),
                int(columns[-1] - columns[0] + 1),
                int(rows[-1] - rows[0] + 1),
            ]
            out.append((number, rle(binary), area, bbox))
        return out
