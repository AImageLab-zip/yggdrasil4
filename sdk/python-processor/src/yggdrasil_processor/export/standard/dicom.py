"""DICOM SEG and DICOM SR (TID 1500), written with highdicom (``specs/export/native-v1.md``
§11.2, §11.3).

- ``dicom-seg``: one Segmentation instance (``BINARY``, one segment per label the mask holds)
  per labelmap annotation of a DICOM series (on its volume geometry) or of a single-frame DICOM
  image, referencing the de-identified source instances; patient and study attributes come from
  those instances, so the SEG names the same pseudonymous patient.
- ``dicom-seg-labelmap``: the same as Label Map Segmentation (Supplement 243, ``LABELMAP``):
  one frame per slice holding segment numbers, as the stored mask does.
- ``dicom-sr``: one Comprehensive 3D SR measurement report (TID 1500) per DICOM series and
  reader: each shape as a planar ROI group (TID 1410; SCOORD on an instance for 2D pixel shapes,
  SCOORD3D in the series' frame of reference for volume shapes) with its label as the finding
  and its measurements, and each classification or number answer on the series or one of its
  instances as a measurement group (TID 1501) of qualitative evaluations or a numeric value.

Labels, options and tasks become coded concepts: their ``OntologyCode`` when its system is
SNOMED CT, RadLex, LOINC or DCM, else a code of the private scheme ``99YGG`` (the local ID, its
name as meaning). What a format cannot hold is listed with the reason in
``<format>/yggdrasil-report.json``.
"""

from __future__ import annotations

import io
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, ClassVar

from ...labelmap import Geometry
from ..plugins import AnnotationInfo, AssetInfo, EntityInfo, Exporter, ExportView, Output
from .common import LabelmapUse, Report, affine_lps, alnum, labelmap_error, mask_array, to_lps

__all__ = ["DicomExporter"]

SEG, SEG_LABELMAP, SR = "dicom-seg", "dicom-seg-labelmap", "dicom-sr"
PRIVATE = "99YGG"
"""The private coding scheme of project-local codes (PS3.16 8.2: ``99`` prefix)."""
MANUFACTURER = "AImageLab"
MODEL = "Yggdrasil export worker"
_HEAD = 512 * 1024
_SCHEMES = {
    "http://snomed.info/sct": "SCT",
    "snomed ct": "SCT",
    "snomed": "SCT",
    "sct": "SCT",
    "http://www.radlex.org": "RADLEX",
    "http://radlex.org": "RADLEX",
    "radlex": "RADLEX",
    "http://loinc.org": "LN",
    "loinc": "LN",
    "ln": "LN",
    "http://dicom.nema.org/resources/ontology/dcm": "DCM",
    "dcm": "DCM",
}
_UNITS = {"°": "deg", "deg": "deg", "mm²": "mm2", "mm³": "mm3", "px": "{pixel}", "HU": "[hnsf'U]"}
_SHAPES = frozenset(
    {
        "ygg.geometry.point",
        "ygg.geometry.line",
        "ygg.geometry.polyline",
        "ygg.geometry.angle",
        "ygg.geometry.cobb",
        "ygg.geometry.bidirectional",
        "ygg.geometry.box",
        "ygg.geometry.polygon",
        "ygg.geometry.freehand",
        "ygg.geometry.ellipse",
        "ygg.geometry.oriented-box",
        "ygg.geometry.probe",
    }
)
_ANSWERS = frozenset(
    {
        "ygg.classification.single",
        "ygg.classification.multi",
        "ygg.classification.boolean",
        "ygg.classification.ordinal",
        "ygg.value.number",
    }
)


def _da_tm(when: datetime) -> tuple[str, str]:
    return when.strftime("%Y%m%d"), when.strftime("%H%M%S")


def concept(code: Any, local_id: str, name: str) -> Any:
    """A label's, option's or task's coded concept: its ontology code when the system is one
    DICOM names, else ``(local ID, 99YGG, name)``."""
    from highdicom.sr.coding import CodedConcept

    if isinstance(code, Mapping) and isinstance(code.get("system"), str):
        scheme = _SCHEMES.get(str(code["system"]).strip().rstrip("/").lower())
        if scheme is not None and code.get("code"):
            meaning = str(code.get("display") or name)[:64]
            return CodedConcept(str(code["code"]), scheme, meaning)
    return CodedConcept(local_id, PRIVATE, name[:64] or local_id)


def ucum(unit: Any) -> Any:
    from highdicom.sr.coding import CodedConcept

    text = str(unit).strip() if unit else ""
    value = _UNITS.get(text, text) or "1"
    meaning = {"1": "no units"}.get(value, value)
    return CodedConcept(value, "UCUM", meaning)


@dataclass(frozen=True)
class _Record:
    """An annotation the SR reports: a shape, or a classification or number answer."""

    id: str
    task: str
    family: str
    target: tuple[str, str]
    body: Mapping[str, Any]
    selector: Mapping[str, Any] | None
    reader: str


def _volume_zero(meta: Mapping[str, Any], instances: Sequence[AssetInfo]) -> list[AssetInfo]:
    """The instances of a series' first volume (volume-v1 §7), or all of a one-volume series."""
    keys = meta.get("volumes")
    if not isinstance(keys, list) or not keys or not isinstance(keys[0], Mapping):
        return list(instances)
    fields = {f for k in keys if isinstance(k, Mapping) for f in k if f != "index"}
    wanted = {f: keys[0][f] for f in fields if f in keys[0]}

    def own(asset: AssetInfo) -> dict[str, Any]:
        dicom = (asset.meta or {}).get("dicom") or {}
        return {f: dicom[f] for f in fields if f in dicom}

    return [a for a in instances if own(a) == wanted]


def _shapes(geometry: Mapping[str, Any]) -> list[tuple[str, list[list[float]]]]:
    """A selector geometry as SCOORD graphic types and points (still in its own space)."""
    kind = geometry.get("type")
    if kind == "Point":
        return [("POINT", [list(geometry["coordinates"])])]
    if kind == "LineString":
        return [("POLYLINE", [list(p) for p in geometry["coordinates"]])]
    if kind == "MultiLineString":
        return [("POLYLINE", [list(p) for p in line]) for line in geometry["coordinates"]]
    if kind == "Polygon":
        ring = [list(p) for p in geometry["coordinates"][0]]
        if ring[0] != ring[-1]:
            ring.append(list(ring[0]))
        return [("POLYGON", ring)]
    if kind == "Box":
        low, high = list(geometry["min"]), list(geometry["max"])
        flat = [a for a in range(len(low)) if low[a] == high[a]]
        if len(low) == 3 and len(flat) != 1:
            return []
        axes = [a for a in range(len(low)) if a not in flat][:2]

        def corner(first: bool, second: bool) -> list[float]:
            point = list(low)
            point[axes[0]] = high[axes[0]] if first else low[axes[0]]
            point[axes[1]] = high[axes[1]] if second else low[axes[1]]
            return point

        corners = [corner(False, False), corner(True, False), corner(True, True)]
        corners += [corner(False, True), corner(False, False)]
        return [("POLYGON", corners)]
    centre = list(geometry.get("center") or [])
    axes_ = [list(a) for a in geometry.get("axes") or []]
    if kind == "Ellipse" and len(axes_) == 2:
        first, second = sorted(axes_, key=lambda a: -math.hypot(*a))
        points = [
            [c + s * a for c, a in zip(centre, axis, strict=True)]
            for axis in (first, second)
            for s in (1, -1)
        ]
        return [("ELLIPSE", points)]
    if kind == "OrientedBox" and len(axes_) == 2:
        a, b = axes_
        corners = [
            [c + sa * x + sb * y for c, x, y in zip(centre, a, b, strict=True)]
            for sa, sb in ((1, 1), (-1, 1), (-1, -1), (1, -1))
        ]
        return [("POLYGON", [*corners, corners[0]])]
    return []


class DicomExporter(Exporter):
    """DICOM SEG (binary and label map) and DICOM SR TID 1500."""

    formats: ClassVar[tuple[str, ...]] = (SEG, SEG_LABELMAP, SR)

    @classmethod
    def missing(cls) -> str | None:
        try:
            import highdicom  # noqa: F401
            import numpy  # noqa: F401
            import pydicom  # noqa: F401
        except ImportError:
            return "highdicom: install yggdrasil-processor[export,formats]"
        return None

    def __init__(self, formats: frozenset[str]) -> None:
        super().__init__(formats)
        self.series_meta: dict[str, Mapping[str, Any]] = {}
        self.labelmaps: list[LabelmapUse] = []
        self.records: list[_Record] = []
        self.masks: set[str] = set()
        self.series_targets: set[str] = set()
        self.asset_targets: set[str] = set()
        self.instances: dict[str, list[AssetInfo]] = {}
        self.instance_series: dict[str, str] = {}
        self.heads: dict[str, Any] = {}
        self.reports = {f: Report(f) for f in formats}

    # --- Planning -------------------------------------------------------------------------

    def entity(self, view: ExportView, entity: EntityInfo) -> None:
        if entity.kind == "series":
            self.series_meta[entity.id] = {
                k: entity.meta[k] for k in ("geometry", "volumes") if k in entity.meta
            }

    def annotation(self, view: ExportView, annotation: AnnotationInfo) -> None:
        kind, target = annotation.target
        if kind not in ("series", "asset"):
            return
        if annotation.family == "ygg.segmentation.labelmap" and self.selected & {SEG, SEG_LABELMAP}:
            use = LabelmapUse.of(annotation)
            if use is not None and annotation.envelope.get("frame") in (None, 0):
                self.labelmaps.append(use)
                self.masks.add(use.mask)
                (self.series_targets if kind == "series" else self.asset_targets).add(target)
        elif SR in self.selected and annotation.family in _SHAPES | _ANSWERS:
            self.records.append(
                _Record(
                    annotation.id,
                    annotation.task,
                    annotation.family,
                    annotation.target,
                    annotation.body,
                    annotation.selector,
                    annotation.reader,
                )
            )
            (self.series_targets if kind == "series" else self.asset_targets).add(target)

    def asset(self, view: ExportView, asset: AssetInfo) -> bool:
        if asset.derived:
            return asset.id in self.masks
        if asset.format != "dicom":
            return False
        if asset.parent in self.series_targets or asset.id in self.asset_targets:
            self.instances.setdefault(asset.parent, []).append(asset)
            self.instance_series[asset.id] = asset.parent
            return True
        return False

    # --- Writing --------------------------------------------------------------------------

    async def head(self, view: ExportView, asset_id: str) -> Any:
        """An instance's attributes up to its pixel data (pydicom, ``stop_before_pixels``)."""
        if asset_id in self.heads:
            return self.heads[asset_id]
        import pydicom

        data = await view.head(asset_id, _HEAD)
        try:
            dataset = pydicom.dcmread(io.BytesIO(data), stop_before_pixels=True)
        except Exception:  # a header longer than the head: read it whole
            dataset = pydicom.dcmread(
                io.BytesIO(await view.read(asset_id)), stop_before_pixels=True
            )
        self.heads[asset_id] = dataset
        return dataset

    async def series_heads(self, view: ExportView, series_id: str) -> list[Any]:
        meta = self.series_meta.get(series_id, {})
        found = _volume_zero(meta, self.instances.get(series_id, []))
        return [await self.head(view, a.id) for a in sorted(found, key=lambda a: a.id)]

    def segment_names(self, view: ExportView, task: str) -> dict[str, tuple[str, Any]]:
        return {str(t["id"]): (str(t["name"]), t.get("code")) for t in view.terms(task, "labels")}

    async def write(self, view: ExportView, out: Output) -> None:
        if self.selected & {SEG, SEG_LABELMAP}:
            for use in sorted(self.labelmaps, key=lambda u: u.id):
                await self.write_seg(view, out, use)
                view.check()
        if SR in self.selected:
            await self.write_reports(view, out)
        for fmt in sorted(self.selected):
            await self.reports[fmt].write(out)

    async def write_seg(self, view: ExportView, out: Output, use: LabelmapUse) -> None:
        kind, target = use.target
        selected = view.selected_labels(use.task)
        segments = [
            (v, label) for v, label in use.segments if selected is None or label in selected
        ]
        formats = sorted(self.selected & {SEG, SEG_LABELMAP})

        def skip(reason: str) -> None:
            for fmt in formats:
                self.reports[fmt].skip("annotation", use.id, reason)

        if kind == "series":
            geometry = view.geometry(target)
            if geometry is None:
                return skip("the series has no volume geometry")
            heads = await self.series_heads(view, target)
            if not heads:
                return skip("the series has no DICOM instances in the export")
        else:
            if target not in self.instance_series:
                return skip("the image is not a DICOM instance of the export")
            heads = [await self.head(view, target)]
            frames = int(getattr(heads[0], "NumberOfFrames", 1) or 1)
            if frames != 1:
                return skip("masks of multi-frame instances are not written as SEG")
            geometry = Geometry.pixel(int(heads[0].Columns), int(heads[0].Rows))
        if not getattr(heads[0], "FrameOfReferenceUID", None):
            return skip("the source instances have no Frame of Reference UID, which SEG needs")
        plaintext = await view.read(use.mask)
        names = self.segment_names(view, use.task)
        for fmt in formats:
            try:
                data = await view.run(
                    self.segmentation,
                    view,
                    fmt,
                    use,
                    segments,
                    names,
                    heads,
                    geometry,
                    kind == "series",
                    plaintext,
                )
            except Exception as error:  # highdicom and the mask reader raise many types
                self.reports[fmt].skip("annotation", use.id, labelmap_error(error))
                continue
            if data is None:
                self.reports[fmt].skip("annotation", use.id, "the mask holds no selected label")
                continue
            await out.add(f"{fmt}/{use.task}/{use.id}.dcm", data)
            self.reports[fmt].written += 1

    @staticmethod
    def segmentation(
        view: ExportView,
        fmt: str,
        use: LabelmapUse,
        segments: Sequence[tuple[int, str]],
        names: Mapping[str, tuple[str, Any]],
        heads: Sequence[Any],
        geometry: Geometry,
        volume: bool,
        plaintext: bytes,
    ) -> bytes | None:
        import highdicom as hd
        import numpy as np
        from pydicom.sr.codedict import codes
        from pydicom.valuerep import DA, TM

        array = mask_array(plaintext, geometry, {v: v for v, _ in segments})
        present = [int(v) for v in np.unique(array) if v != 0]
        if not present:
            return None
        # Segment numbers are 1 to n (PS3.3 C.8.20.2): the labels the mask holds, in value order.
        table = np.zeros(int(array.max()) + 1, dtype=np.uint16)
        labels = dict(segments)
        descriptions = []
        for number, value in enumerate(present, 1):
            table[value] = number
            label = labels[value]
            name, code = names.get(label, (label, None))
            descriptions.append(
                hd.seg.SegmentDescription(
                    segment_number=number,
                    segment_label=name[:64],
                    segmented_property_category=concept(None, "label", "Yggdrasil label"),
                    segmented_property_type=concept(code, label, name),
                    algorithm_type=(
                        hd.seg.SegmentAlgorithmTypeValues.SEMIAUTOMATIC
                        if use.reader.startswith("processor-")
                        else hd.seg.SegmentAlgorithmTypeValues.MANUAL
                    ),
                    algorithm_identification=(
                        hd.AlgorithmIdentificationSequence(
                            name=use.reader[:64],
                            version="1",
                            family=codes.cid7162.ArtificialIntelligence,
                        )
                        if use.reader.startswith("processor-")
                        else None
                    ),
                    tracking_id=f"{use.id}#{number}",
                    tracking_uid=view.uid("seg-track", use.id, str(number)),
                )
            )
        numbers = table[array].astype(np.uint8 if len(present) < 256 else np.uint16)
        pixels: Any
        if volume:
            pixels = hd.Volume(
                numbers,
                np.array(affine_lps(geometry)),
                "PATIENT",
                frame_of_reference_uid=str(heads[0].FrameOfReferenceUID),
            )
        else:
            pixels = numbers
        day, time = _da_tm(view.created)
        task_name = str(view.text(view.task(use.task).get("name")) or use.task)
        seg = hd.seg.Segmentation(
            source_images=list(heads),
            pixel_array=pixels,
            segmentation_type=(
                hd.seg.SegmentationTypeValues.LABELMAP
                if fmt == SEG_LABELMAP
                else hd.seg.SegmentationTypeValues.BINARY
            ),
            segment_descriptions=descriptions,
            series_instance_uid=view.uid(fmt, "series", use.id),
            series_number=9700 + (fmt == SEG_LABELMAP),
            sop_instance_uid=view.uid(fmt, "instance", use.id),
            instance_number=1,
            manufacturer=MANUFACTURER,
            manufacturer_model_name=MODEL,
            software_versions=str(view.generator.get("version") or "0"),
            device_serial_number=str(view.generator.get("worker") or "0")[:64],
            content_label=alnum(use.task, "SEG").upper()[:16],
            content_description=task_name[:64],
            series_description=f"{task_name} ({use.reader})"[:64],
            content_date=day,
            content_time=time,
            series_date=day,
            series_time=time,
        )
        seg.InstanceCreationDate, seg.InstanceCreationTime = DA(day), TM(time)
        buffer = io.BytesIO()
        seg.save_as(buffer)
        return buffer.getvalue()

    # --- SR -------------------------------------------------------------------------------

    def series_of(self, record: _Record) -> str | None:
        kind, target = record.target
        return target if kind == "series" else self.instance_series.get(target)

    async def write_reports(self, view: ExportView, out: Output) -> None:
        report = self.reports[SR]
        groups: dict[tuple[str, str], list[_Record]] = {}
        for record in sorted(self.records, key=lambda r: r.id):
            series = self.series_of(record)
            if series is None or not self.instances.get(series):
                report.skip("annotation", record.id, "its image is not a DICOM instance")
                continue
            groups.setdefault((series, record.reader), []).append(record)
        for (series, reader), records in sorted(groups.items()):
            heads = await self.series_heads(view, series)
            for record in records:
                if record.target[0] == "asset":
                    await self.head(view, record.target[1])
            by_asset = {
                a: self.heads[a] for a in self.heads if self.instance_series.get(a) == series
            }
            if not heads and not by_asset:
                for record in records:
                    report.skip("annotation", record.id, "its image is not a DICOM instance")
                continue
            evidence = heads or list(by_asset.values())
            try:
                data, kept = await view.run(
                    self.measurement_report, view, series, reader, records, evidence, by_asset
                )
            except Exception as error:  # highdicom raises many types
                for record in records:
                    report.skip("annotation", record.id, f"{type(error).__name__}: {error}")
                continue
            for record_id, reason in kept.items():
                report.skip("annotation", record_id, reason)
            if data is not None:
                await out.add(f"{SR}/{series}/{reader}.dcm", data)
                report.written += 1
            view.check()

    def measurement_report(
        self,
        view: ExportView,
        series: str,
        reader: str,
        records: Sequence[_Record],
        evidence: Sequence[Any],
        by_asset: Mapping[str, Any],
    ) -> tuple[bytes | None, dict[str, str]]:
        import highdicom as hd
        from pydicom.sr.codedict import codes
        from pydicom.valuerep import DA, TM

        geometry = view.geometry(series)
        frame_of_reference = getattr(evidence[0], "FrameOfReferenceUID", None)
        skipped: dict[str, str] = {}
        groups: list[Any] = []
        for record in records:
            try:
                made = self.groups(view, record, geometry, frame_of_reference, by_asset)
            except (ValueError, TypeError, KeyError, IndexError) as error:
                skipped[record.id] = f"{type(error).__name__}: {error}"
                continue
            if isinstance(made, str):
                skipped[record.id] = made
            else:
                groups += made
        if not groups:
            return None, skipped
        if reader.startswith("user-"):
            observer = hd.sr.ObserverContext(
                observer_type=codes.DCM.Person,
                observer_identifying_attributes=hd.sr.PersonObserverIdentifyingAttributes(
                    # A pseudonymous reader: their user ID as the family name.
                    name=f"{reader[:63]}^"
                ),
            )
        else:
            observer = hd.sr.ObserverContext(
                observer_type=codes.DCM.Device,
                observer_identifying_attributes=hd.sr.DeviceObserverIdentifyingAttributes(
                    uid=view.uid("device", reader), name=reader[:64]
                ),
            )
        content = hd.sr.MeasurementReport(
            observation_context=hd.sr.ObservationContext(
                observer_person_context=observer if reader.startswith("user-") else None,
                observer_device_context=None if reader.startswith("user-") else observer,
            ),
            procedure_reported=codes.SCT.ImagingProcedure,
            imaging_measurements=groups,
        )
        day, time = _da_tm(view.created)
        document = hd.sr.Comprehensive3DSR(
            evidence=list(evidence) + [d for d in by_asset.values() if d not in evidence],
            content=content[0],
            series_instance_uid=view.uid(SR, "series", series, reader),
            series_number=9702,
            sop_instance_uid=view.uid(SR, "instance", series, reader),
            instance_number=1,
            manufacturer=MANUFACTURER,
            is_complete=True,
            content_date=day,
            content_time=time,
            series_date=day,
            series_time=time,
            series_description=f"Measurements ({reader})"[:64],
        )
        document.InstanceCreationDate, document.InstanceCreationTime = DA(day), TM(time)
        buffer = io.BytesIO()
        document.save_as(buffer)
        return buffer.getvalue(), skipped

    def task_concept(self, view: ExportView, task: str) -> Any:
        name = str(view.text(view.task(task).get("name")) or task)
        return concept(None, task, name)

    def term_concept(self, view: ExportView, task: str, key: str, term_id: str) -> Any:
        for term in view.terms(task, key):
            if term["id"] == term_id:
                return concept(term.get("code"), term_id, str(term["name"]))
        return concept(None, term_id, term_id)

    def groups(
        self,
        view: ExportView,
        record: _Record,
        geometry: Geometry | None,
        frame_of_reference: str | None,
        by_asset: Mapping[str, Any],
    ) -> list[Any] | str:
        import highdicom as hd
        from pydicom.sr.codedict import codes

        source = by_asset.get(record.target[1]) if record.target[0] == "asset" else None
        if record.family in _ANSWERS:
            evaluations, measurements = [], []
            task = self.task_concept(view, record.task)
            body = record.body
            if record.family == "ygg.classification.single" and isinstance(body.get("choice"), str):
                evaluations.append(
                    hd.sr.QualitativeEvaluation(
                        task, self.term_concept(view, record.task, "options", body["choice"])
                    )
                )
            elif record.family == "ygg.classification.multi":
                for choice in body.get("choices") or []:
                    evaluations.append(
                        hd.sr.QualitativeEvaluation(
                            task, self.term_concept(view, record.task, "options", str(choice))
                        )
                    )
            elif record.family == "ygg.classification.boolean" and isinstance(
                body.get("value"), bool
            ):
                answer = codes.SCT.Yes if body["value"] else codes.SCT.No
                evaluations.append(hd.sr.QualitativeEvaluation(task, answer))
            elif record.family == "ygg.classification.ordinal" and isinstance(
                body.get("level"), str
            ):
                evaluations.append(
                    hd.sr.QualitativeEvaluation(
                        task, self.term_concept(view, record.task, "scale", body["level"])
                    )
                )
            elif record.family == "ygg.value.number" and isinstance(body.get("value"), int | float):
                unit = (view.task(record.task).get("config") or {}).get("unit")
                measurements.append(hd.sr.Measurement(task, float(body["value"]), ucum(unit)))
            if not evaluations and not measurements:
                return "no answer to report"
            sources = (
                [hd.sr.SourceImageForMeasurementGroup.from_source_image(source)]
                if source is not None
                else None
            )
            return [
                hd.sr.MeasurementsAndQualitativeEvaluations(
                    tracking_identifier=hd.sr.TrackingIdentifier(
                        uid=view.uid(SR, "track", record.id), identifier=record.id
                    ),
                    qualitative_evaluations=evaluations or None,
                    measurements=measurements or None,
                    source_images=sources,
                )
            ]
        selector = record.selector or {}
        shape = selector.get("geometry")
        if not isinstance(shape, Mapping):
            return "a shape without geometry"
        label = record.body.get("label")
        finding = (
            self.term_concept(view, record.task, "labels", str(label))
            if isinstance(label, str)
            else self.task_concept(view, record.task)
        )
        measurements = self.measurements(record)
        regions: list[Any] = []
        space = selector.get("space")
        for graphic, points in _shapes(shape):
            if space == "pixel":
                if source is None:
                    return "a 2D shape on an image that is not a DICOM instance"
                frame = int(selector.get("frame", 0) or 0)
                image = hd.sr.SourceImageForRegion.from_source_image(
                    source,
                    referenced_frame_numbers=(
                        [frame + 1] if int(getattr(source, "NumberOfFrames", 1) or 1) > 1 else None
                    ),
                )
                data = [[p[0] + 0.5, p[1] + 0.5] for p in points]
                # 2D SCOORD has no POLYGON: a closed polygon is a POLYLINE whose last point is
                # its first (PS3.3 C.18.6.1.2).
                flat = "POLYLINE" if graphic == "POLYGON" else graphic
                regions.append(
                    hd.sr.ImageRegion(
                        hd.sr.GraphicTypeValues[flat], _array(data), source_image=image
                    )
                )
            elif space in ("voxel", "patient-LPS"):
                if space == "voxel":
                    if geometry is None:
                        return "a voxel shape on a series without volume geometry"
                    data = [to_lps(geometry, p) for p in points]
                else:
                    data = [[float(v) for v in p] for p in points]
                reference = selector.get("frameOfReference")
                uid = frame_of_reference if reference in (None, "series") else str(reference)
                if not uid:
                    return "the series has no Frame of Reference UID"
                if graphic == "POLYGON":
                    data[-1] = list(data[0])
                regions.append(
                    hd.sr.ImageRegion3D(
                        hd.sr.GraphicTypeValues3D[graphic],
                        _array(data),
                        frame_of_reference_uid=uid,
                    )
                )
            else:
                return f"shapes in the {space} space are not DICOM"
        if not regions:
            return f"a {shape.get('type')} has no SR region type"
        out = []
        for n, region in enumerate(regions):
            identifier = record.id if len(regions) == 1 else f"{record.id}#{n + 1}"
            out.append(
                hd.sr.PlanarROIMeasurementsAndQualitativeEvaluations(
                    tracking_identifier=hd.sr.TrackingIdentifier(
                        uid=view.uid(SR, "track", identifier), identifier=identifier
                    ),
                    referenced_region=region,
                    finding_type=finding,
                    measurements=measurements if n == 0 else None,
                )
            )
        return out

    @staticmethod
    def measurements(record: _Record) -> list[Any]:
        import highdicom as hd
        from highdicom.sr.coding import CodedConcept
        from pydicom.sr.codedict import codes

        names = {
            "length": codes.SCT.Length,
            "perimeter": codes.SCT.Perimeter,
            "longAxis": codes.SCT.LongAxis,
            "shortAxis": codes.SCT.ShortAxis,
            "area": codes.SCT.Area,
            "volume": codes.SCT.Volume,
            "angle": codes.SCT.Angle,
            "mean": codes.SCT.Mean,
            "sd": codes.SCT.StandardDeviation,
            "min": codes.SCT.Minimum,
            "max": codes.SCT.Maximum,
            "value": CodedConcept("value", PRIVATE, "Image value"),
        }
        measured = record.body.get("measurements")
        if not isinstance(measured, Mapping):
            return []
        out = []
        for quantity, name in names.items():
            value = measured.get(quantity)
            if isinstance(value, Mapping) and isinstance(value.get("value"), int | float):
                number = float(value["value"])
                if math.isfinite(number):
                    out.append(hd.sr.Measurement(name, number, ucum(value.get("unit"))))
        return out


def _array(points: Sequence[Sequence[float]]) -> Any:
    import numpy as np

    return np.array(points, dtype=float)
