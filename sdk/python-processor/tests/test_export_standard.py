"""The export worker's standard formats (``specs/export/native-v1.md`` §11), against the
in-memory fake, each read back with its own tool: highdicom for DICOM SEG and SR, nibabel and
the datalists for nnU-Net and MONAI, pybids and the BIDS validator, pycocotools, Hugging Face
``datasets``. nnU-Net's and MONAI's own loaders need PyTorch: they run when installed.

``YGG_REQUIRE_LOADERS=1`` (CI's SDK job) turns a missing tool into a failure instead of a skip.
"""

from __future__ import annotations

import asyncio
import importlib
import io
import json
import os
import zipfile
from pathlib import Path
from typing import Any

import httpx2
import nibabel
import numpy as np
import pydicom
import pytest
from fake_export_api import FakeExportApi
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import UID, ExplicitVRLittleEndian, generate_uid
from test_export import RECEIPT, files_of, run_one

from yggdrasil_processor.export.cli import plugin_descriptor
from yggdrasil_processor.export.labelmaps import png
from yggdrasil_processor.export.plugins import (
    AnnotationInfo,
    Exporter,
    ExporterError,
    ExportView,
    Output,
    discover,
)
from yggdrasil_processor.export.standard import STANDARD_FORMATS
from yggdrasil_processor.export.standard.coco import rle
from yggdrasil_processor.export.standard.layouts import bids_suffix
from yggdrasil_processor.export.worker import DESCRIPTOR, ExportWorker, WorkerSettings
from yggdrasil_processor.labelmap import Geometry, write_labelmap
from yggdrasil_processor.volumes import dicom_geometry

REQUIRE = os.environ.get("YGG_REQUIRE_LOADERS") == "1"


def need(module: str) -> Any:
    """A reader the test needs: skipped when missing, unless ``YGG_REQUIRE_LOADERS=1``."""
    if REQUIRE:
        return importlib.import_module(module)
    return pytest.importorskip(module)


# numpy, pydicom and nibabel come with the SDK's `volumes` extra, which every SDK test run has.
hd = need("highdicom")
nib: Any = nibabel  # partly untyped

CT_STORAGE = "1.2.840.10008.5.1.4.1.1.2"
MR_STORAGE = "1.2.840.10008.5.1.4.1.1.4"
DX_STORAGE = "1.2.840.10008.5.1.4.1.1.1.1"
ROWS, COLUMNS = 6, 5


def label(id_: str, name: str, code: dict[str, str] | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"id": id_, "name": name, "color": "#30A46C"}
    if code:
        out["code"] = code
    return out


LIVER = {"system": "http://snomed.info/sct", "code": "10200004", "display": "Liver"}
MANIFEST: dict[str, Any] = {
    "manifestVersion": 3,
    "structure": {},
    "tasks": [
        {
            "id": "organs",
            "name": "Organs",
            "type": "ygg.segmentation.labelmap@1",
            "level": "series",
            "readers": 2,
            "config": {
                "labels": [
                    label("liver", "Liver", LIVER),
                    label("tumour", "Tumour"),
                    label("cyst", "Cyst"),
                ]
            },
        },
        {
            "id": "marks",
            "name": "Marks",
            "type": "ygg.geometry.line@1",
            "level": "series",
            "config": {"labels": [label("lesion", "Lesion")]},
        },
        {
            "id": "centre",
            "name": "Centre",
            "type": "ygg.geometry.point@1",
            "level": "series",
            "config": {"labels": [label("c", "Centre")]},
        },
        {
            "id": "grade",
            "name": "Grade",
            "type": "ygg.classification.single@1",
            "level": "series",
            "config": {"options": [{"id": "low", "name": "Low"}, {"id": "high", "name": "High"}]},
        },
        {
            "id": "volume",
            "name": "Volume",
            "type": "ygg.value.number@1",
            "level": "series",
            "config": {"unit": "mL"},
        },
        {
            "id": "objects",
            "name": "Objects",
            "type": "ygg.geometry.polygon@1",
            "level": "asset",
            "config": {"labels": [label("cat", "Cat"), label("dog", "Dog")]},
        },
        {
            "id": "boxes",
            "name": "Boxes",
            "type": "ygg.geometry.box@1",
            "level": "asset",
            "config": {"labels": [label("cat", "Cat")]},
        },
        {
            "id": "regions",
            "name": "Regions",
            "type": "ygg.segmentation.labelmap@1",
            "level": "asset",
            "config": {"labels": [label("sky", "Sky"), label("sea", "Sea")]},
        },
    ],
}


def dicom(
    sop_class: str,
    study: str,
    series: str,
    frame: str | None,
    position: list[float] | None,
    number: int,
    modality: str,
    **extra: Any,
) -> tuple[bytes, dict[str, Any]]:
    """A de-identified single-frame DICOM instance and its asset metadata."""
    uid = generate_uid()
    ds = Dataset()
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = UID(sop_class)
    meta.MediaStorageSOPInstanceUID = uid
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds.file_meta = meta
    ds.SOPClassUID, ds.SOPInstanceUID = UID(sop_class), uid
    ds.StudyInstanceUID, ds.SeriesInstanceUID = study, series
    ds.PatientID, ds.PatientName = "YGG-P1", "Anonymous^Patient"
    ds.PatientBirthDate = ds.PatientSex = ds.AccessionNumber = ds.ReferringPhysicianName = ""
    ds.StudyDate, ds.StudyTime, ds.StudyID = "20260101", "000000", "1"
    ds.Modality, ds.SeriesNumber, ds.InstanceNumber = modality, 1, number
    ds.Manufacturer = "Synthetic"
    asset_meta: dict[str, Any] = {
        "sopInstanceUid": uid,
        "instanceNumber": number,
        "rows": ROWS,
        "columns": COLUMNS,
    }
    if frame is not None:
        ds.FrameOfReferenceUID = frame
    if position is not None:
        ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
        ds.ImagePositionPatient = position
        ds.PixelSpacing = [0.8, 0.7]
        ds.SliceThickness = 2.5
        asset_meta.update(
            {
                "imagePositionPatient": position,
                "imageOrientationPatient": [1, 0, 0, 0, 1, 0],
                "pixelSpacing": [0.8, 0.7],
            }
        )
    for key, value in extra.items():
        setattr(ds, key, value)
    ds.Rows, ds.Columns, ds.SamplesPerPixel = ROWS, COLUMNS, 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = ds.BitsStored = 16
    ds.HighBit, ds.PixelRepresentation = 15, 1
    ds.RescaleSlope, ds.RescaleIntercept = 1, 0
    values = np.arange(ROWS * COLUMNS, dtype=np.int16).reshape(ROWS, COLUMNS) + 100 * number
    ds.PixelData = values.tobytes()
    out = io.BytesIO()
    pydicom.dcmwrite(out, ds, enforce_file_format=True)
    return out.getvalue(), {
        "kind": "asset",
        "format": "dicom",
        "mediaType": "application/dicom",
        "dicom": asset_meta,
    }


def volume_series(
    fake: FakeExportApi, patient: str, slices: int, modality: str, sop_class: str, **extra: Any
) -> tuple[dict[str, Any], list[dict[str, Any]], Geometry, list[str], list[np.ndarray[Any, Any]]]:
    """A study and a volume series of ``slices`` DICOM instances (in reverse order of position,
    so the export must sort them), its assets, geometry, SOP instance UIDs (in k order) and
    pixel values."""
    study_uid, series_uid, frame = generate_uid(), generate_uid(), generate_uid()
    files = [
        dicom(
            sop_class, study_uid, series_uid, frame, [0.0, 0.0, 2.5 * k], k + 1, modality, **extra
        )
        for k in range(slices)
    ]
    geometry, _ = dicom_geometry(
        [(m["dicom"]["imagePositionPatient"], [1, 0, 0, 0, 1, 0], [0.8, 0.7]) for _, m in files],
        ROWS,
        COLUMNS,
    )
    study = fake.entity("study", patient, {"label": "baseline"})
    series = fake.entity(
        "series",
        study["id"],
        {"description": modality, "geometry": geometry.to_json()},
        modality="ygg.volume@1",
        deidReceipt=RECEIPT,
    )
    assets = [fake.asset(series["id"], data, meta) for data, meta in reversed(files)]
    uids = [m["dicom"]["sopInstanceUid"] for _, m in files]
    return study, [series, *assets], geometry, uids, []


def ct_mask(geometry: Geometry, shift: int = 0) -> np.ndarray[Any, Any]:
    """A mask ``[k, j, i]``: liver (1) in slices 1 and 2, tumour (2) inside it."""
    i, j, k = geometry.dimensions
    mask = np.zeros((k, j, i), dtype=np.uint8)
    mask[1:3, 1:5, 1 + shift : 4] = 1
    mask[2, 2:4, 2] = 2
    return mask


def build(fake: FakeExportApi) -> dict[str, Any]:
    fake.current_manifest = MANIFEST
    objects: list[dict[str, Any]] = []
    out: dict[str, Any] = {}

    def annotate(
        task: str,
        target: dict[str, str],
        body: dict[str, Any],
        type_: str,
        selector: dict[str, Any] | None = None,
        status: str = "accepted",
    ) -> str:
        payload: dict[str, Any] = {"body": body}
        if selector is not None:
            payload["selector"] = selector
        # One reader (the fake's admin, who signs, YGG1 1.7) for every annotation: one SR
        # document per series.
        annotation = fake.annotation(f"{task}@3", target, payload, status=status, type_=type_)
        objects.append(annotation)
        return str(annotation["envelope"]["id"])

    def labelmap(
        task: str,
        target: dict[str, str],
        geometry: Geometry,
        mask: np.ndarray[Any, Any],
        segments: list[tuple[int, str]],
        status: str,
        space: str,
    ) -> str:
        asset = fake.asset(
            target["id"] if target["kind"] == "series" else out["picture_series"],
            write_labelmap(geometry, mask.astype(np.uint8).tobytes()),
        )
        objects.append(asset)
        selector = (
            {"space": "voxel", "frameOfReference": "series"}
            if space == "voxel"
            else {"space": "pixel"}
        )
        return annotate(
            task,
            target,
            {
                "mask": {"asset": asset["id"], "encoding": "nifti+gzip"},
                "segments": [{"value": v, "label": lab} for v, lab in segments],
            },
            "ygg.segmentation.labelmap@1",
            selector,
            status,
        )

    # A CT volume: two readers' masks, shapes, answers.
    patient = fake.entity("patient", None, {"pseudonym": "P-1"})
    study, ct, geometry, uids, _ = volume_series(fake, patient["id"], 4, "CT", CT_STORAGE)
    objects += [patient, study, *ct]
    ct_id = ct[0]["id"]
    target = {"kind": "series", "id": ct_id}
    segments = [(1, "liver"), (2, "tumour")]
    out.update(ct=ct_id, ct_geometry=geometry, ct_uids=uids)
    out["ct_accepted"] = labelmap(
        "organs", target, geometry, ct_mask(geometry), segments, "accepted", "voxel"
    )
    out["ct_submitted"] = labelmap(
        "organs", target, geometry, ct_mask(geometry, 1), segments, "submitted", "voxel"
    )
    out["line"] = annotate(
        "marks",
        target,
        {
            "label": "lesion",
            "measurements": {"scale": "spacing", "length": {"value": 2.1, "unit": "mm"}},
        },
        "ygg.geometry.line@1",
        {
            "space": "voxel",
            "frameOfReference": "series",
            "geometry": {"type": "LineString", "coordinates": [[1, 1, 2], [4, 1, 2]]},
        },
    )
    out["point"] = annotate(
        "centre",
        target,
        {"label": "c"},
        "ygg.geometry.point@1",
        {
            "space": "voxel",
            "frameOfReference": "series",
            "geometry": {"type": "Point", "coordinates": [2, 3, 1]},
        },
    )
    out["grade"] = annotate("grade", target, {"choice": "high"}, "ygg.classification.single@1")
    out["volume"] = annotate("volume", target, {"value": 12.5}, "ygg.value.number@1")

    # An MR volume (T1 timing): BIDS.
    patient2 = fake.entity("patient", None, {"pseudonym": "P-2"})
    study2, mr, mr_geometry, _, _ = volume_series(
        fake,
        patient2["id"],
        3,
        "MR",
        MR_STORAGE,
        RepetitionTime=500,
        EchoTime=15,
        MagneticFieldStrength=3,
    )
    objects += [patient2, study2, *mr]
    out.update(mr=mr[0]["id"])
    out["mr_mask"] = labelmap(
        "organs",
        {"kind": "series", "id": mr[0]["id"]},
        mr_geometry,
        ct_mask(mr_geometry),
        segments,
        "accepted",
        "voxel",
    )

    # A picture: COCO.
    patient3 = fake.entity("patient", None, {"pseudonym": "P-3"})
    study3 = fake.entity("study", patient3["id"], {"label": "photos"})
    pictures = fake.entity(
        "series", study3["id"], {"description": "Photos"}, modality="ygg.image2d@1"
    )
    out["picture_series"] = pictures["id"]
    picture = fake.asset(
        pictures["id"],
        png(8, 6, 8, bytes(range(48))),
        {
            "kind": "asset",
            "format": "png",
            "mediaType": "image/png",
            "image": {"width": 8, "height": 6},
        },
    )
    objects += [patient3, study3, pictures, picture]
    on_picture = {"kind": "asset", "id": picture["id"]}
    out["picture"] = picture["id"]
    out["polygon"] = annotate(
        "objects",
        on_picture,
        {"label": "dog"},
        "ygg.geometry.polygon@1",
        {
            "space": "pixel",
            "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [4, 0], [4, 3], [0, 0]]]},
        },
    )
    out["box"] = annotate(
        "boxes",
        on_picture,
        {"label": "cat"},
        "ygg.geometry.box@1",
        {"space": "pixel", "geometry": {"type": "Box", "min": [1, 1], "max": [3, 4]}},
    )
    regions = np.zeros((1, 6, 8), dtype=np.uint8)
    regions[0, :2, :] = 1
    regions[0, 4:, 2:6] = 2
    out["regions"] = regions[0]
    out["regions_annotation"] = labelmap(
        "regions",
        on_picture,
        Geometry.pixel(8, 6),
        regions,
        [(1, "sky"), (2, "sea")],
        "accepted",
        "pixel",
    )

    # A 2D DICOM radiograph with a frame of reference: SEG and SR on its pixels.
    dx_study_uid, dx_series_uid = generate_uid(), generate_uid()
    data, meta = dicom(DX_STORAGE, dx_study_uid, dx_series_uid, generate_uid(), None, 1, "DX")
    dx = fake.entity("series", study3["id"], {"description": "DX"}, modality="ygg.image2d@1")
    dx_asset = fake.asset(dx["id"], data, meta)
    objects += [dx, dx_asset]
    on_dx = {"kind": "asset", "id": dx_asset["id"]}
    out.update(dx=dx["id"], dx_asset=dx_asset["id"], dx_uid=meta["dicom"]["sopInstanceUid"])
    dx_mask = np.zeros((1, ROWS, COLUMNS), dtype=np.uint8)
    dx_mask[0, 1:3, 1:3] = 1
    out["dx_mask"] = dx_mask[0]
    saved = out["picture_series"]
    out["picture_series"] = dx["id"]
    out["dx_labelmap"] = labelmap(
        "regions", on_dx, Geometry.pixel(COLUMNS, ROWS), dx_mask, [(1, "sky")], "accepted", "pixel"
    )
    out["picture_series"] = saved
    out["dx_polygon"] = annotate(
        "objects",
        on_dx,
        {"label": "cat"},
        "ygg.geometry.polygon@1",
        {
            "space": "pixel",
            "geometry": {"type": "Polygon", "coordinates": [[[1, 1], [3, 1], [3, 4], [1, 1]]]},
        },
    )
    out["objects"] = objects
    return out


PARAMETERS: dict[str, Any] = {
    "formats": ["ygg-native", *STANDARD_FORMATS],
    "licence": {"name": "Creative Commons Attribution 4.0 International", "spdx": "CC-BY-4.0"},
    "card": {"title": "Standard formats"},
}


@pytest.fixture(scope="module")
def exported(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    fake = FakeExportApi()
    built = build(fake)
    export = fake.add_export(built["objects"], PARAMETERS)
    run_one(fake, tmp_path_factory.mktemp("standard"))
    state = fake.exports[export]
    assert state["status"] == "ready", (
        fake.note(export, state["error"]) if state["error"] else state
    )
    (data,) = fake.parts[export].values()
    root = tmp_path_factory.mktemp("archive")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        archive.extractall(root)
    return {**built, "files": files_of(data), "root": root}


def report(exported: dict[str, Any], fmt: str) -> dict[str, Any]:
    document: dict[str, Any] = json.loads(exported["files"][f"{fmt}/yggdrasil-report.json"])
    return document


def test_the_manifest_lists_exporter_files(exported: dict[str, Any]) -> None:
    manifest = json.loads(exported["files"]["manifest.json"])
    roles = {f["path"]: f["role"] for f in manifest["files"]}
    for fmt in STANDARD_FORMATS:
        assert roles[f"{fmt}/yggdrasil-report.json"] == "exporter"
    assert all(
        role == "exporter" for path, role in roles.items() if path.split("/")[0] in STANDARD_FORMATS
    )
    card = json.loads(exported["files"]["dataset-card.json"])
    assert card["formats"] == PARAMETERS["formats"]


# --- DICOM SEG --------------------------------------------------------------------------------


@pytest.mark.parametrize("fmt", ["dicom-seg", "dicom-seg-labelmap"])
def test_dicom_seg_of_a_volume(exported: dict[str, Any], fmt: str) -> None:
    data = exported["files"][f"{fmt}/organs/{exported['ct_accepted']}.dcm"]
    seg = hd.seg.segread(io.BytesIO(data))
    assert seg.SegmentationType == ("LABELMAP" if fmt == "dicom-seg-labelmap" else "BINARY")
    assert seg.PatientID == "YGG-P1"
    descriptions = [seg.get_segment_description(n) for n in seg.segment_numbers]
    assert [d.segment_label for d in descriptions] == ["Liver", "Tumour"]
    liver = descriptions[0].segmented_property_type
    assert (liver.value, liver.scheme_designator) == ("10200004", "SCT")
    assert descriptions[1].segmented_property_type.scheme_designator == "99YGG"
    pixels = seg.get_pixels_by_source_instance(
        exported["ct_uids"], combine_segments=True, skip_overlap_checks=True
    )
    assert np.array_equal(pixels, ct_mask(exported["ct_geometry"]))
    # Both readers' masks are exported, and the same inputs give the same UIDs.
    other = hd.seg.segread(
        io.BytesIO(exported["files"][f"{fmt}/organs/{exported['ct_submitted']}.dcm"])
    )
    assert other.SeriesInstanceUID != seg.SeriesInstanceUID
    assert str(seg.SOPInstanceUID).startswith("2.25.")


def test_dicom_seg_of_a_2d_image(exported: dict[str, Any]) -> None:
    data = exported["files"][f"dicom-seg/regions/{exported['dx_labelmap']}.dcm"]
    seg = hd.seg.segread(io.BytesIO(data))
    pixels = seg.get_pixels_by_source_instance([exported["dx_uid"]], combine_segments=True)
    assert np.array_equal(pixels[0], exported["dx_mask"])
    skipped = {s["id"]: s["reason"] for s in report(exported, "dicom-seg")["skipped"]}
    # The picture is not DICOM, the MR is.
    assert "not a DICOM instance" in skipped[exported["regions_annotation"]]
    assert exported["mr_mask"] not in skipped


# --- DICOM SR ---------------------------------------------------------------------------------


def test_dicom_sr_tid_1500(exported: dict[str, Any]) -> None:
    files = exported["files"]
    (path,) = [p for p in files if p.startswith(f"dicom-sr/{exported['ct']}/")]
    sr = hd.sr.srread(io.BytesIO(files[path]))
    assert sr.SOPClassUID == "1.2.840.10008.5.1.4.1.1.88.34"  # Comprehensive 3D SR
    assert sr.PatientID == "YGG-P1"
    groups = {str(g.tracking_identifier): g for g in sr.content.get_planar_roi_measurement_groups()}
    line = groups[exported["line"]]
    assert line.finding_type.meaning == "Lesion"
    assert line.roi.GraphicType == "POLYLINE"
    (length,) = line.get_measurements()
    assert (length.name.value, length.value, length.unit.value) == ("410668003", 2.1, "mm")
    point = groups[exported["point"]].roi
    assert point.GraphicType == "POINT"
    geometry = exported["ct_geometry"]
    expected = [geometry.origin[a] + [2 * 0.7, 3 * 0.8, 1 * 2.5][a] for a in range(3)]
    assert np.allclose(np.asarray(point.GraphicData, dtype=float), expected)
    answers = sr.content.get_image_measurement_groups()
    evaluations = [
        (e.name.meaning, e.value.meaning) for g in answers for e in g.get_qualitative_evaluations()
    ]
    assert ("Grade", "High") in evaluations
    numbers = [
        (m.name.meaning, m.value, m.unit.value) for g in answers for m in g.get_measurements()
    ]
    assert ("Volume", 12.5, "mL") in numbers


def test_dicom_sr_of_a_2d_shape(exported: dict[str, Any]) -> None:
    files = exported["files"]
    (path,) = [p for p in files if p.startswith(f"dicom-sr/{exported['dx']}/")]
    sr = hd.sr.srread(io.BytesIO(files[path]))
    (group,) = sr.content.get_planar_roi_measurement_groups()
    assert group.roi.GraphicType == "POLYLINE"  # closed: 2D SCOORD has no POLYGON
    data = np.asarray(group.roi.GraphicData, dtype=float).reshape(-1, 2)
    assert np.allclose(data[0], [1.5, 1.5]) and np.allclose(
        data[-1], data[0]
    )  # pixel centres are DICOM's corners plus ½
    assert group.reference_type.value == "111030"  # Image Region
    skipped = {s["id"] for s in report(exported, "dicom-sr")["skipped"]}
    assert exported["polygon"] in skipped  # the picture is not DICOM


# --- nnU-Net, MONAI, BIDS ---------------------------------------------------------------------


def test_nnunet_dataset(exported: dict[str, Any]) -> None:
    root = exported["root"] / "nnunet" / "Dataset501_organs"
    dataset = json.loads((root / "dataset.json").read_text())
    assert dataset["labels"] == {"background": 0, "Liver": 1, "Tumour": 2}
    assert dataset["channel_names"] == {"0": "CT"}
    assert dataset["numTraining"] == 2 == len(list((root / "labelsTr").iterdir()))
    cases = json.loads((root / "cases.json").read_text())["cases"]
    ct_case = next(c for c in cases if c["series"] == exported["ct"])
    assert ct_case["annotation"] == exported["ct_accepted"]  # one label per image: accepted
    image = nib.load(root / "imagesTr" / f"{ct_case['case']}_0000.nii.gz")
    labels = nib.load(root / "labelsTr" / f"{ct_case['case']}.nii.gz")
    assert image.shape == labels.shape == exported["ct_geometry"].dimensions
    assert np.allclose(image.affine, labels.affine)
    # The image is the series' pixels, sorted along the normal; the labels the mask's.
    voxels = np.asarray(image.dataobj)
    assert voxels.dtype == np.int16
    assert voxels[0, 0, 0] == 100 and voxels[0, 0, 3] == 400
    assert np.array_equal(
        np.asarray(labels.dataobj).transpose(2, 1, 0), ct_mask(exported["ct_geometry"])
    )
    skipped = {s["id"] for s in report(exported, "nnunet")["skipped"]}
    assert exported["ct_submitted"] in skipped
    try:
        from nnunetv2.experiment_planning.verify_dataset_integrity import (
            verify_dataset_integrity,
        )
    except ImportError:
        return  # nnU-Net needs PyTorch: its own check runs where it is installed
    verify_dataset_integrity(str(root), num_processes=1)


def test_monai_datalist(exported: dict[str, Any]) -> None:
    root = exported["root"] / "monai" / "organs"
    dataset = json.loads((root / "dataset.json").read_text())
    assert dataset["labels"] == {"0": "background", "1": "Liver", "2": "Tumour"}
    ct_entries = [t for t in dataset["training"] if t["series"] == exported["ct"]]
    # Every reader's label, beside the same image.
    assert {t["annotation"] for t in ct_entries} == {
        exported["ct_accepted"],
        exported["ct_submitted"],
    }
    for entry in dataset["training"]:
        assert (root / entry["image"]).is_file() and (root / entry["label"]).is_file()
    try:
        from monai.data import load_decathlon_datalist
    except ImportError:
        return  # MONAI needs PyTorch: its loader runs where it is installed
    listed = load_decathlon_datalist(str(root / "dataset.json"), True, "training", str(root))
    assert len(listed) == dataset["numTraining"]


def test_bids_dataset(exported: dict[str, Any]) -> None:
    bids = need("bids")
    validator = need("bids_validator")
    root = exported["root"] / "bids"
    raw = sorted(
        "/" + str(p.relative_to(root))
        for p in root.rglob("*")
        if p.is_file()
        and "derivatives" not in p.parts
        and p.name != "yggdrasil-report.json"
        and p.name != ".bidsignore"
    )
    assert "/sub-001/ses-01/anat/sub-001_ses-01_T1w.nii.gz" in raw
    check = validator.BIDSValidator()
    assert all(check.is_bids(path) for path in raw), [p for p in raw if not check.is_bids(p)]
    layout = bids.BIDSLayout(str(root), derivatives=True)
    (t1,) = layout.get(suffix="T1w", extension=".nii.gz")
    assert t1.get_metadata()["RepetitionTime"] == 0.5
    (dseg,) = layout.get(suffix="dseg", extension=".nii.gz", desc="organs")
    assert nib.load(dseg.path).shape == nib.load(t1.path).shape
    participants = (root / "participants.tsv").read_text().splitlines()
    assert participants[0].split("\t")[0] == "participant_id" and len(participants) == 2
    skipped = {s["id"]: s["reason"] for s in report(exported, "bids")["skipped"]}
    assert "not an MR series" in skipped[exported["ct"]]


@pytest.mark.parametrize(
    ("description", "timing", "suffix"),
    [
        ("Ax FLAIR", {}, "FLAIR"),
        ("t2_tse_tra", {}, "T2w"),
        ("MPRAGE", {}, "T1w"),
        ("", {"RepetitionTime": 9000, "EchoTime": 90, "InversionTime": 2500}, "FLAIR"),
        ("", {"RepetitionTime": 4000, "EchoTime": 100}, "T2w"),
        ("", {"RepetitionTime": 3000, "EchoTime": 15}, "PDw"),
        ("", {}, None),
    ],
)
def test_bids_suffix(description: str, timing: dict[str, float], suffix: str | None) -> None:
    ds = Dataset()
    ds.Modality = "MR"
    ds.SeriesDescription = description
    for key, value in timing.items():
        setattr(ds, key, value)
    assert bids_suffix(ds) == suffix


# --- COCO and Hugging Face --------------------------------------------------------------------


def test_coco(exported: dict[str, Any]) -> None:
    coco_api = need("pycocotools.coco")
    root = exported["root"]
    objects = coco_api.COCO(str(root / "coco" / "objects.json"))
    (image,) = [i for i in objects.dataset["images"] if i["ygg_asset"] == exported["picture"]]
    assert (root / image["file_name"]).is_file()  # the original, in the native layout
    (dog,) = objects.loadAnns(objects.getAnnIds(imgIds=[image["id"]]))
    assert objects.loadCats(dog["category_id"])[0]["name"] == "Dog"
    assert dog["bbox"] == [0.5, 0.5, 4.0, 3.0]
    boxes = coco_api.COCO(str(root / "coco" / "boxes.json"))
    (box,) = boxes.loadAnns(boxes.getAnnIds())
    assert box["bbox"] == [1.5, 1.5, 2.0, 3.0] and box["area"] == 6.0
    regions = coco_api.COCO(str(root / "coco" / "regions.json"))
    picture = next(i for i in regions.dataset["images"] if i["ygg_asset"] == exported["picture"])
    found = {
        regions.loadCats(a["category_id"])[0]["name"]: regions.annToMask(a)
        for a in regions.loadAnns(regions.getAnnIds(imgIds=[picture["id"]]))
    }
    assert np.array_equal(found["Sky"], exported["regions"] == 1)
    assert np.array_equal(found["Sea"], exported["regions"] == 2)


def test_rle_matches_pycocotools() -> None:
    mask_utils = need("pycocotools.mask")
    mask = np.zeros((5, 7), dtype=np.uint8)
    mask[0, 0] = mask[1:4, 2:5] = mask[4, 6] = 1
    encoded = rle(mask)
    compressed = mask_utils.frPyObjects(encoded, 5, 7)
    assert np.array_equal(mask_utils.decode(compressed), mask)
    assert rle(np.zeros((2, 2)))["counts"] == [4]


def test_hugging_face(exported: dict[str, Any]) -> None:
    datasets = need("datasets")
    root = exported["root"] / "huggingface"
    readme = (root / "README.md").read_text()
    assert readme.startswith("---\nlicense: cc-by-4.0\n")
    grade = datasets.load_dataset(str(root), "grade", split="train")
    assert grade.num_rows == 1
    row = grade[0]
    assert row["choice"] == "high" and row["file"].startswith("data/")
    shapes = datasets.load_dataset(str(root), "objects", split="train")
    assert shapes.num_rows == 2
    assert all(f is not None and f.endswith((".png", ".dcm")) for f in shapes["file"])


def test_statistics_report(exported: dict[str, Any]) -> None:
    files = exported["files"]
    report = json.loads(files["statistics-report/report.json"])
    assert report["dataset"]["patients"] >= 1 and report["dataset"]["images"] >= 1
    tasks = {task["id"]: task for task in report["tasks"]}
    # One reader writes every annotation here: labels are counted, nothing to agree on.
    assert {label["id"]: label["count"] for label in tasks["regions"]["labels"]}["sky"] >= 1
    assert all(row["value"] is None for row in tasks["grade"]["agreement"])
    page = files["statistics-report/report.html"].decode()
    assert page.startswith("<!doctype html>") and "<script" not in page
    assert files["statistics-report/labels.csv"].startswith(b"task,label,name,count,size\n")
    assert files["statistics-report/methods.md"].startswith(b"The dataset comprised")


# --- The plugin API ---------------------------------------------------------------------------


def test_the_shipped_descriptor_lists_every_standard_format() -> None:
    formats = json.loads(DESCRIPTOR.read_bytes())["formats"]
    assert set(STANDARD_FORMATS) <= set(formats)
    assert set(STANDARD_FORMATS) <= set(discover())
    assert (
        plugin_descriptor(DESCRIPTOR.read_bytes())
        == (
            json.dumps(json.loads(DESCRIPTOR.read_bytes()), indent=2, ensure_ascii=False) + "\n"
        ).encode()
    )


class Echo(Exporter):
    """A third-party exporter: one line per annotation."""

    formats = ("echo",)
    escape = False

    def __init__(self, formats: frozenset[str]) -> None:
        super().__init__(formats)
        self.seen: list[str] = []

    def annotation(self, view: ExportView, annotation: AnnotationInfo) -> None:
        self.seen.append(f"{annotation.task}:{annotation.id}")

    async def write(self, view: ExportView, out: Output) -> None:
        await out.add("echo/annotations.txt", "\n".join(sorted(self.seen)).encode())
        await out.stream("echo/chunks.txt", (b"a" * 10 for _ in range(3)))
        if self.escape:
            await out.add("../escape.txt", b"no")


class Escaping(Echo):
    escape = True


def run_with(fake: FakeExportApi, tmp_path: Path, exporters: dict[str, type[Exporter]]) -> None:
    http = httpx2.AsyncClient(transport=fake.transport(), base_url="https://api.test")
    exporter = ExportWorker(
        processor_id=fake.processor_id,
        token=fake.token,
        keys=fake.keys,
        descriptor=fake.descriptor,
        state_path=tmp_path / "trust.json",
        api=http,
        root=fake.root,
        wait=0,
        settings=WorkerSettings(chunk_bytes=5 << 20),
        exporters=exporters,
    )
    asyncio.run(exporter.run(max_exports=1))


def with_echo() -> FakeExportApi:
    """A fake whose worker is registered with a descriptor that lists the plugin's format."""
    descriptor = json.loads(FakeExportApi().descriptor)
    listed = {**descriptor, "formats": ["ygg-native", "echo"]}
    return FakeExportApi(descriptor=(json.dumps(listed) + "\n").encode())


def test_a_plugin_exports(tmp_path: Path) -> None:
    fake = with_echo()
    built = build(fake)
    export = fake.add_export(built["objects"], {"formats": ["ygg-native", "echo"]})
    run_with(fake, tmp_path, {"echo": Echo})
    assert fake.exports[export]["status"] == "ready"
    (data,) = fake.parts[export].values()
    files = files_of(data)
    assert files["echo/chunks.txt"] == b"a" * 30
    assert f"organs:{built['ct_accepted']}" in files["echo/annotations.txt"].decode()
    assert not any(p.startswith(("coco/", "dicom-seg/")) for p in files)  # only what was asked
    manifest = json.loads(files["manifest.json"])
    assert {"path": "echo/chunks.txt", "role": "exporter"}.items() <= next(
        f for f in manifest["files"] if f["path"] == "echo/chunks.txt"
    ).items()


def test_a_plugin_writes_under_its_folder_only(tmp_path: Path) -> None:
    fake = with_echo()
    export = fake.add_export(build(fake)["objects"], {"formats": ["ygg-native", "echo"]})
    run_with(fake, tmp_path, {"echo": Escaping})
    state = fake.exports[export]
    assert state["status"] == "failed"
    assert "under its formats' folders only" in json.dumps(fake.note(export, state["error"]))


def test_a_plugin_format_must_be_registered(tmp_path: Path) -> None:
    fake = FakeExportApi()
    export = fake.add_export(build(fake)["objects"], {"formats": ["ygg-native", "echo"]})
    run_with(fake, tmp_path, {"echo": Echo})
    state = fake.exports[export]
    assert state["status"] == "failed"
    assert "does not write echo" in json.dumps(fake.note(export, state["error"]))


def test_output_paths() -> None:
    async def nothing(*_: Any) -> None:
        return None

    out = Output(["coco"], nothing, nothing)
    for bad in ("other/x.json", "coco/../x", "coco//x", "coco/./x"):
        with pytest.raises(ExporterError):
            out.check(bad)
    assert out.check("coco/a.json") == "coco/a.json"
    with pytest.raises(ExporterError):
        out.check("coco/a.json")
