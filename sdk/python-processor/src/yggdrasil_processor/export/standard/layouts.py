"""Training dataset layouts of volume segmentations: nnU-Net v2, MONAI (a Decathlon-style
datalist) and BIDS (``specs/export/native-v1.md`` §11.4 to §11.6).

Each labelmap task on volume series becomes a dataset. The series' volume (its first, for a
series of several; volume-v1 §7) is converted to NIfTI on its canonical geometry, exactly the
grid its masks lie on, and each mask is written beside it with the task's selected labels
numbered 1 to n in the manifest's order (0 is background):

- ``nnunet/Dataset5NN_<Task>/``: ``imagesTr/case_NNNN_0000.nii.gz``, ``labelsTr/case_NNNN.nii.gz``,
  ``dataset.json`` and ``cases.json`` (which series and annotation each case is). nnU-Net holds
  one label per image: the consensus when one is recorded, else the best status, else the
  earliest (:func:`.common.choose`).
- ``monai/<task>/``: ``images/<series>.nii.gz``, ``labels/<annotation>.nii.gz`` and
  ``dataset.json`` whose ``training`` list pairs each image with every reader's label (MONAI's
  ``load_decathlon_datalist``).
- ``bids/``: a raw BIDS dataset of the MR series whose contrast the de-identified header tells
  (``anat``: ``T1w``, ``T2w``, ``FLAIR``, ``PDw``, ``T2starw``; by the series description, else
  by repetition, echo and inversion times), subjects and sessions numbered in ID order
  (``participants.tsv`` names each subject's patient), and the masks as a derivative
  (``derivatives/yggdrasil``, ``desc-<task>_dseg`` with its ``dseg.tsv``), one per image as for
  nnU-Net. Other series are not BIDS and are listed in the report.

The volume is held in memory while it is written (as float32 voxels, then its NIfTI bytes).
"""

from __future__ import annotations

import io
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, ClassVar

from ...labelmap import write_labelmap
from ..native import dumps
from ..plugins import AnnotationInfo, AssetInfo, EntityInfo, Exporter, ExportView, Output
from .common import (
    LabelmapUse,
    Numbering,
    Report,
    alnum,
    choose,
    labelmap_error,
    mask_array,
    numbering,
)

__all__ = ["VolumeLayouts", "bids_suffix"]

NNUNET, MONAI, BIDS = "nnunet", "monai", "bids"
BIDS_VERSION = "1.10.0"
_HEAD = 512 * 1024


def bids_suffix(dataset: Any) -> str | None:
    """The BIDS ``anat`` suffix of an MR series from its de-identified header: words of the
    series description or protocol name, else the timing (TR, TE, TI in milliseconds); None
    when neither tells."""
    if str(getattr(dataset, "Modality", "")).upper() != "MR":
        return None
    words = " ".join(
        str(getattr(dataset, k, "") or "") for k in ("SeriesDescription", "ProtocolName")
    ).lower()
    for pattern, suffix in (
        (r"flair", "FLAIR"),
        (r"t2\s*\*|t2star|swi|\bgre\b", "T2starw"),
        (r"\bpd\b|proton", "PDw"),
        (r"t2", "T2w"),
        (r"t1|mprage|spgr", "T1w"),
    ):
        if re.search(pattern, words):
            return suffix

    def number(keyword: str) -> float | None:
        try:
            value = getattr(dataset, keyword, None)
            return float(value) if value not in (None, "") else None
        except (TypeError, ValueError):
            return None

    tr, te, ti = number("RepetitionTime"), number("EchoTime"), number("InversionTime")
    if tr is None or te is None:
        return None
    if ti is not None and ti >= 1500 and tr >= 4000:
        return "FLAIR"
    if tr < 1000 and te < 30:
        return "T1w"
    if tr >= 2000 and te >= 60:
        return "T2w"
    if tr >= 2000 and te < 30:
        return "PDw"
    return None


@dataclass
class _Series:
    id: str
    study: str | None
    meta: Mapping[str, Any]
    assets: list[AssetInfo] = field(default_factory=list)
    uses: list[LabelmapUse] = field(default_factory=list)


@dataclass
class _Bids:
    """A series' place in the BIDS dataset."""

    subject: str
    session: str
    suffix: str
    sidecar: dict[str, Any]
    run: int | None = None

    def stem(self) -> str:
        run = f"_run-{self.run}" if self.run is not None else ""
        return f"sub-{self.subject}_ses-{self.session}{run}"

    def folder(self) -> str:
        return f"sub-{self.subject}/ses-{self.session}/anat"


class VolumeLayouts(Exporter):
    """nnU-Net v2, MONAI and BIDS layouts of volume segmentations."""

    formats: ClassVar[tuple[str, ...]] = (NNUNET, MONAI, BIDS)

    @classmethod
    def missing(cls) -> str | None:
        try:
            import nibabel  # noqa: F401
            import numpy  # noqa: F401
            import pydicom  # noqa: F401
        except ImportError:
            return "numpy, nibabel and pydicom: install yggdrasil-processor[export,formats]"
        return None

    def __init__(self, formats: frozenset[str]) -> None:
        super().__init__(formats)
        self.patients: dict[str, Mapping[str, Any]] = {}
        self.studies: dict[str, str | None] = {}
        self.series: dict[str, _Series] = {}
        self.masks: set[str] = set()
        self.subjects: dict[str, str] = {}
        """BIDS subject labels to patient IDs."""
        self.reports = {f: Report(f) for f in formats}

    def entity(self, view: ExportView, entity: EntityInfo) -> None:
        if entity.kind == "patient":
            self.patients[entity.id] = {"site": entity.site}
        elif entity.kind == "study":
            self.studies[entity.id] = entity.parent
        else:
            meta = {k: entity.meta[k] for k in ("geometry", "volumes") if k in entity.meta}
            self.series[entity.id] = _Series(entity.id, entity.parent, meta)

    def annotation(self, view: ExportView, annotation: AnnotationInfo) -> None:
        if annotation.family != "ygg.segmentation.labelmap":
            return
        kind, target = annotation.target
        if kind != "series" or annotation.envelope.get("frame") is not None:
            return
        use = LabelmapUse.of(annotation)
        series = self.series.get(target)
        if use is None or series is None:
            return
        series.uses.append(use)
        self.masks.add(use.mask)

    def asset(self, view: ExportView, asset: AssetInfo) -> bool:
        if asset.derived:
            return asset.id in self.masks
        series = self.series.get(asset.parent)
        if series is None or not series.uses:
            return False
        series.assets.append(asset)
        return True

    # --- Writing --------------------------------------------------------------------------

    def skip(self, formats: Sequence[str], kind: str, object_id: str, reason: str) -> None:
        for fmt in formats:
            self.reports[fmt].skip(kind, object_id, reason)

    async def write(self, view: ExportView, out: Output) -> None:
        targets = [s for _, s in sorted(self.series.items()) if s.uses]
        tasks = sorted({u.task for s in targets for u in s.uses})
        numbers = {
            t: numbering(view, t, (u for s in targets for u in s.uses if u.task == t))
            for t in tasks
        }
        bids = await self.bids_places(view, targets) if BIDS in self.selected else {}
        cases: dict[str, list[dict[str, Any]]] = {t: [] for t in tasks}
        training: dict[str, list[dict[str, Any]]] = {t: [] for t in tasks}
        channels: dict[str, str] = {}
        written_bids: list[tuple[_Bids, str, str]] = []
        for series in targets:
            view.check()
            wanted = [f for f in sorted(self.selected) if f != BIDS or series.id in bids]
            if not wanted:
                continue
            if view.geometry(series.id) is None:
                self.skip(wanted, "series", series.id, "the series has no volume geometry")
                continue
            try:
                image, modality = await self.image(view, series)
            except Exception as error:  # the volume readers raise many types
                self.skip(wanted, "series", series.id, f"its volume does not read: {error}")
                continue
            by_task: dict[str, list[LabelmapUse]] = {}
            for use in series.uses:
                by_task.setdefault(use.task, []).append(use)
            place = bids.get(series.id)
            if place is not None:
                await out.add(
                    f"{BIDS}/{place.folder()}/{place.stem()}_{place.suffix}.nii.gz",
                    image,
                    compress=False,
                )
                await out.add(
                    f"{BIDS}/{place.folder()}/{place.stem()}_{place.suffix}.json",
                    dumps(place.sidecar),
                )
                self.reports[BIDS].written += 1
            for task in sorted(by_task):
                uses = sorted(by_task[task], key=lambda u: u.id)
                labels = numbers[task]
                chosen = choose(uses)
                masks: dict[str, bytes] = {}
                for use in uses if MONAI in self.selected else [chosen]:
                    try:
                        masks[use.id] = await self.label(view, series, use, labels)
                    except Exception as error:  # the mask reader raises many types
                        self.skip(wanted, "annotation", use.id, labelmap_error(error))
                if NNUNET in self.selected and chosen.id in masks:
                    n = len(cases[task]) + 1
                    case = f"case_{n:04d}"
                    folder = self.nnunet_folder(tasks, task)
                    await out.add(f"{folder}/imagesTr/{case}_0000.nii.gz", image, compress=False)
                    await out.add(
                        f"{folder}/labelsTr/{case}.nii.gz", masks[chosen.id], compress=False
                    )
                    cases[task].append(
                        {
                            "case": case,
                            "series": series.id,
                            "annotation": chosen.id,
                            "reader": chosen.reader,
                            "status": chosen.status,
                        }
                    )
                    channels.setdefault(task, modality)
                    self.reports[NNUNET].written += 1
                    for use in uses:
                        if use.id != chosen.id:
                            self.reports[NNUNET].skip(
                                "annotation",
                                use.id,
                                f"nnU-Net holds one label per image: {chosen.id} was taken",
                            )
                if MONAI in self.selected and masks:
                    base = f"{MONAI}/{task}"
                    await out.add(f"{base}/images/{series.id}.nii.gz", image, compress=False)
                    for use in uses:
                        if use.id not in masks:
                            continue
                        await out.add(
                            f"{base}/labels/{use.id}.nii.gz", masks[use.id], compress=False
                        )
                        training[task].append(
                            {
                                "image": f"images/{series.id}.nii.gz",
                                "label": f"labels/{use.id}.nii.gz",
                                "series": series.id,
                                "annotation": use.id,
                                "reader": use.reader,
                                "status": use.status,
                            }
                        )
                        self.reports[MONAI].written += 1
                    channels.setdefault(task, modality)
                if place is not None and chosen.id in masks:
                    desc = alnum(task)
                    stem = f"{place.stem()}_desc-{desc}_dseg"
                    folder = f"{BIDS}/derivatives/yggdrasil/{place.folder()}"
                    await out.add(f"{folder}/{stem}.nii.gz", masks[chosen.id], compress=False)
                    await out.add(f"{folder}/{stem}.tsv", self.dseg_tsv(labels))
                    written_bids.append((place, task, chosen.id))
        if NNUNET in self.selected:
            for task in tasks:
                if cases[task]:
                    await self.nnunet_dataset(
                        view,
                        out,
                        tasks,
                        task,
                        numbers[task],
                        channels.get(task, "image"),
                        cases[task],
                    )
        if MONAI in self.selected:
            for task in tasks:
                if training[task]:
                    await self.monai_dataset(
                        view, out, task, numbers[task], channels.get(task, "image"), training[task]
                    )
        if BIDS in self.selected and bids:
            await self.bids_dataset(view, out, bids, written_bids)
        for fmt in sorted(self.selected):
            await self.reports[fmt].write(out)

    async def image(self, view: ExportView, series: _Series) -> tuple[bytes, str]:
        """The series' first volume as gzipped NIfTI, and its modality (DICOM's, else
        ``image``)."""
        from ...job import Asset, Entity
        from ...volumes import load_series, nifti_bytes

        assets = []
        for info in sorted(series.assets, key=lambda a: a.id):
            name = Path(info.path).name
            assets.append(
                Asset(
                    info.id,
                    series.id,
                    Path(name),
                    dict(info.meta or {}),
                    data=await view.read(info.id),
                )
            )
        entity = Entity("series", series.id, series.study, dict(series.meta), assets=assets)
        modality: str | None = None
        dicom = next((a for a in assets if a.format == "dicom"), None)
        if dicom is not None and dicom.data is not None:
            modality = await view.run(_modality, dicom.data)
        volume = await view.run(load_series, entity)
        data = await view.run(nifti_bytes, volume)
        return data, modality or "image"

    async def label(
        self, view: ExportView, series: _Series, use: LabelmapUse, labels: Numbering
    ) -> bytes:
        geometry = view.geometry(series.id)
        plaintext = await view.read(use.mask)

        if geometry is None:
            raise ValueError("the series has no volume geometry")

        def convert() -> bytes:
            array = mask_array(plaintext, geometry, labels.values(use))
            wide = len(labels.labels) > 255
            voxels = array.astype("<u2" if wide else "u1").tobytes()
            return write_labelmap(geometry, voxels, "uint16" if wide else "uint8")

        return await view.run(convert)

    @staticmethod
    def dseg_tsv(labels: Numbering) -> bytes:
        rows = ["index\tname"] + [f"{n}\t{name}" for n, (_, name) in enumerate(labels.labels, 1)]
        return ("\n".join(rows) + "\n").encode("utf-8")

    @staticmethod
    def nnunet_folder(tasks: Sequence[str], task: str) -> str:
        return f"{NNUNET}/Dataset{501 + tasks.index(task):03d}_{alnum(task)}"

    async def nnunet_dataset(
        self,
        view: ExportView,
        out: Output,
        tasks: Sequence[str],
        task: str,
        labels: Numbering,
        channel: str,
        cases: list[dict[str, Any]],
    ) -> None:
        folder = self.nnunet_folder(tasks, task)
        name = str(view.text(view.task(task).get("name")) or task)
        licence = view.params.licence or {}
        dataset = {
            "channel_names": {"0": channel},
            "labels": {"background": 0, **{n: i for i, (_, n) in enumerate(labels.labels, 1)}},
            "numTraining": len(cases),
            "file_ending": ".nii.gz",
            "name": name,
            "description": f"{view.project.get('title')}: {name} (export {view.export_id})",
            "reference": "Yggdrasil by AImageLab",
            "licence": str(licence.get("spdx") or licence.get("name") or ""),
            "release": view.created.date().isoformat(),
        }
        await out.add(f"{folder}/dataset.json", dumps(dataset))
        await out.add(f"{folder}/cases.json", dumps({"task": task, "cases": cases}))

    async def monai_dataset(
        self,
        view: ExportView,
        out: Output,
        task: str,
        labels: Numbering,
        channel: str,
        training: list[dict[str, Any]],
    ) -> None:
        name = str(view.text(view.task(task).get("name")) or task)
        licence = view.params.licence or {}
        dataset = {
            "name": name,
            "description": f"{view.project.get('title')}: {name} (export {view.export_id})",
            "reference": "Yggdrasil by AImageLab",
            "licence": str(licence.get("spdx") or licence.get("name") or ""),
            "tensorImageSize": "3D",
            "modality": {"0": channel},
            "labels": {
                "0": "background",
                **{str(i): n for i, (_, n) in enumerate(labels.labels, 1)},
            },
            "numTraining": len(training),
            "numTest": 0,
            "training": training,
            "test": [],
        }
        await out.add(f"{MONAI}/{task}/dataset.json", dumps(dataset))

    # --- BIDS -----------------------------------------------------------------------------

    async def bids_places(self, view: ExportView, targets: Sequence[_Series]) -> dict[str, _Bids]:
        """Where each MR series goes in the BIDS dataset (the others are listed as skipped)."""
        import pydicom

        found: dict[str, tuple[str, dict[str, Any]]] = {}
        for series in targets:
            first = next(
                (a for a in sorted(series.assets, key=lambda a: a.id) if a.format == "dicom"),
                None,
            )
            if first is None:
                self.reports[BIDS].skip("series", series.id, "no DICOM header tells its contrast")
                continue
            head = await view.head(first.id, _HEAD)
            try:
                dataset = pydicom.dcmread(io.BytesIO(head), stop_before_pixels=True)
            except Exception:
                dataset = pydicom.dcmread(
                    io.BytesIO(await view.read(first.id)), stop_before_pixels=True
                )
            suffix = bids_suffix(dataset)
            if suffix is None:
                self.reports[BIDS].skip(
                    "series",
                    series.id,
                    "not an MR series whose contrast (T1w, T2w, FLAIR, PDw, T2starw) its header "
                    "tells",
                )
                continue
            found[series.id] = (suffix, _sidecar(dataset, series.id))
        subjects: dict[str, str] = {}
        sessions: dict[str, str] = {}
        places: dict[str, _Bids] = {}
        patients = sorted({self.studies.get(self.series[s].study or "") or "" for s in found})
        width = max(3, len(str(len(patients))))
        for n, patient in enumerate(patients, 1):
            subjects[patient] = f"{n:0{width}d}"
        for patient in patients:
            studies = sorted(
                {
                    self.series[s].study or ""
                    for s in found
                    if self.studies.get(self.series[s].study or "") == patient
                }
            )
            for n, study in enumerate(studies, 1):
                sessions[study] = f"{n:02d}"
        for series_id, (suffix, sidecar) in sorted(found.items()):
            study = self.series[series_id].study or ""
            patient = self.studies.get(study) or ""
            places[series_id] = _Bids(subjects[patient], sessions[study], suffix, sidecar)
        groups: dict[tuple[str, str, str], list[_Bids]] = {}
        for place in places.values():
            groups.setdefault((place.subject, place.session, place.suffix), []).append(place)
        for same in groups.values():
            if len(same) > 1:
                for n, place in enumerate(same, 1):
                    place.run = n
        self.subjects = {v: k for k, v in subjects.items()}
        return places

    async def bids_dataset(
        self,
        view: ExportView,
        out: Output,
        places: Mapping[str, _Bids],
        derived: Sequence[tuple[_Bids, str, str]],
    ) -> None:
        title = str(view.params.card.get("title") or view.project.get("title") or "Yggdrasil")
        licence = view.params.licence or {}
        generated = [
            {"Name": "Yggdrasil export worker", "Version": str(view.generator.get("version") or "")}
        ]
        description = {
            "Name": title,
            "BIDSVersion": BIDS_VERSION,
            "DatasetType": "raw",
            "License": str(licence.get("spdx") or licence.get("name") or ""),
            "Acknowledgements": "Yggdrasil by AImageLab",
            "GeneratedBy": generated,
        }
        await out.add(f"{BIDS}/dataset_description.json", dumps(description))
        await out.add(
            f"{BIDS}/README",
            (
                f"{title}\n\nExported by Yggdrasil (export {view.export_id}). Subjects and "
                "sessions are numbered in the order of the patients' and studies' IDs; "
                "participants.tsv names each subject's patient. Segmentations are in "
                "derivatives/yggdrasil.\n"
            ).encode(),
        )
        await out.add(f"{BIDS}/.bidsignore", b"yggdrasil-report.json\n")
        rows = ["participant_id\tygg_patient\tsite"]
        used = sorted({p.subject for p in places.values()})
        for subject in used:
            patient = self.subjects[subject]
            site = (self.patients.get(patient) or {}).get("site") or "n/a"
            rows.append(f"sub-{subject}\t{patient}\t{site}")
        await out.add(f"{BIDS}/participants.tsv", ("\n".join(rows) + "\n").encode("utf-8"))
        await out.add(
            f"{BIDS}/participants.json",
            dumps(
                {
                    "ygg_patient": {"Description": "The patient's ID in the Yggdrasil project"},
                    "site": {
                        "Description": "The ID of the patient's site in the Yggdrasil project"
                    },
                }
            ),
        )
        if derived:
            await out.add(
                f"{BIDS}/derivatives/yggdrasil/dataset_description.json",
                dumps(
                    {
                        "Name": f"{title}: segmentations",
                        "BIDSVersion": BIDS_VERSION,
                        "DatasetType": "derivative",
                        "GeneratedBy": generated,
                    }
                ),
            )


def _modality(data: bytes) -> str | None:
    import pydicom

    try:
        dataset = pydicom.dcmread(io.BytesIO(data), stop_before_pixels=True)
    except Exception:
        return None
    modality = str(getattr(dataset, "Modality", "") or "")
    return {"MR": "MRI"}.get(modality, modality) or None


def _sidecar(dataset: Any, series_id: str) -> dict[str, Any]:
    out: dict[str, Any] = {"Modality": "MR"}
    for keyword, name, scale in (
        ("MagneticFieldStrength", "MagneticFieldStrength", 1.0),
        ("Manufacturer", "Manufacturer", None),
        ("ManufacturerModelName", "ManufacturersModelName", None),
        ("RepetitionTime", "RepetitionTime", 0.001),
        ("EchoTime", "EchoTime", 0.001),
        ("InversionTime", "InversionTime", 0.001),
        ("FlipAngle", "FlipAngle", 1.0),
        ("SeriesDescription", "SeriesDescription", None),
    ):
        value = getattr(dataset, keyword, None)
        if value in (None, ""):
            continue
        try:
            out[name] = float(value) * scale if scale is not None else str(value)
        except (TypeError, ValueError):
            continue
    out["YggdrasilSeries"] = series_id
    return out
