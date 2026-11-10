"""The annotation importer (`yggdrasil_processor.importer`): an import plan's outputs posted on a
job's targets from a dataset's files, masks turned onto the series' voxels, shapes, tables and
reports; and `metadata_only`, which keeps the runner from downloading the job's assets."""

from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any

import nibabel
import numpy as np
import pytest
from PIL import Image

from yggdrasil_processor import Job, metadata_only
from yggdrasil_processor.importer import Plan, PlanError, import_annotations, main
from yggdrasil_processor.job import METADATA_ONLY, Asset, Entity
from yggdrasil_processor.labelmap import Geometry, read_labelmap

GEOMETRY = {
    "dimensions": [4, 3, 2],
    "spacing": [1.0, 1.0, 2.0],
    "origin": [0.0, 0.0, 0.0],
    "direction": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
}
TASKS: list[dict[str, Any]] = [
    {
        "id": "anatomy",
        "type": "ygg.segmentation.labelmap@1",
        "level": "series",
        "config": {"labels": [{"id": "liver"}, {"id": "tumour"}]},
    },
    {
        "id": "teeth",
        "type": "ygg.geometry.polygon@1",
        "level": "asset",
        "config": {"labels": [{"id": "tooth-11"}, {"id": "tooth-21"}]},
    },
    {
        "id": "boxes",
        "type": "ygg.geometry.box@1",
        "level": "asset",
        "config": {"labels": [{"id": "tooth-11"}]},
    },
    {"id": "grade", "type": "ygg.classification.single@1", "level": "patient"},
    {"id": "findings", "type": "ygg.classification.multi@1", "level": "patient"},
    {"id": "age", "type": "ygg.value.number@1", "level": "patient"},
    {"id": "report", "type": "ygg.value.text@1", "level": "patient"},
    {
        "id": "photo-mask",
        "type": "ygg.segmentation.labelmap@1",
        "level": "asset",
        "config": {"labels": [{"id": "lesion"}]},
    },
]
TYPES = {task["id"]: task["type"] for task in TASKS}


def ras(geometry: dict[str, Any]) -> Any:
    return np.array(Geometry.from_json(geometry).ras_affine())


def patient_job(
    tmp_path: Path, outputs: list[str], *, series: list[Entity], pseudonym: str = "case-001"
) -> Job:
    patient = Entity("patient", "p", None, {"kind": "patient", "pseudonym": pseudonym})
    study = Entity("study", "st", "p", {"kind": "study"})
    patient.children.append(study)
    entities = {"p": patient, "st": study}
    assets: dict[str, Asset] = {}
    for one in series:
        study.children.append(one)
        entities[one.id] = one
        for asset in one.assets:
            assets[asset.id] = asset
    return Job(
        id="j",
        project="pr",
        targets=[patient.target],
        parameters={},
        parameters_hash="",
        outputs={o: f"{o}@1" for o in outputs},
        descriptor={
            "inputs": {"level": "patient", "modalities": ["ygg.volume@1"]},
            "outputs": [{"id": o, "type": TYPES[o]} for o in outputs],
        },
        manifest={"tasks": TASKS},
        entities=entities,
        assets=assets,
        annotations=[],
        work_dir=tmp_path,
        cancelled=threading.Event(),
        logger=lambda entry: None,
    )


def volume_series(description: str | None = None) -> Entity:
    meta: dict[str, Any] = {"kind": "series", "geometry": GEOMETRY}
    if description:
        meta["description"] = description
    return Entity("series", "s1", "st", meta, "ygg.volume@1")


def picture_series(sid: str, description: str, width: int = 5, height: int = 3) -> Entity:
    picture = Asset(
        f"{sid}-a",
        sid,
        Path("unused.png"),
        {"kind": "asset", "format": "png", "image": {"width": width, "height": height}},
        downloaded=False,
    )
    series = Entity(
        "series", sid, "st", {"kind": "series", "description": description}, "ygg.image2d@1"
    )
    series.assets.append(picture)
    return series


def plan(root: Path, *outputs: dict[str, Any]) -> Plan:
    return Plan.parse(
        {"root": str(root), "level": "patient", "modalities": ["ygg.volume@1"], "outputs": outputs}
    )


def save_nifti(path: Path, data: Any, affine: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    nibabel.Nifti1Image(data, affine).to_filename(str(path))  # type: ignore[attr-defined,no-untyped-call,unused-ignore]


def mask_values() -> Any:
    data = np.zeros((4, 3, 2), dtype=np.uint8)
    data[0, 0, 0] = 1
    data[3, 2, 1] = 2
    data[1, 1, 1] = 7  # ignored
    return data


def posted_mask(job: Job) -> tuple[Any, dict[str, Any]]:
    (annotation,) = job.output_annotations
    (asset,) = job.output_assets
    raw = asset.source.read_bytes() if isinstance(asset.source, Path) else asset.source
    labelmap = read_labelmap(raw, Geometry.from_json(GEOMETRY))
    voxels = np.frombuffer(labelmap.voxels, dtype=np.uint8).reshape((4, 3, 2), order="F")
    return voxels, annotation.payload


LABELMAP = {
    "id": "anatomy",
    "type": "ygg.segmentation.labelmap@1",
    "file": "labels/{patient}.nii.gz",
    "labels": {"1": "liver", "2": "tumour"},
    "ignore": [7],
}


def test_a_mask_on_the_series_voxels_is_posted_with_its_labels(tmp_path: Path) -> None:
    save_nifti(tmp_path / "labels/case-001.nii.gz", mask_values(), ras(GEOMETRY))
    job = patient_job(tmp_path, ["anatomy"], series=[volume_series()])
    counts = import_annotations(job, plan(tmp_path, LABELMAP))
    assert counts["anatomy"].posted == 1
    voxels, payload = posted_mask(job)
    segments = {s["value"]: (s["label"], s["voxels"]) for s in payload["body"]["segments"]}
    assert segments == {1: ("liver", 1), 2: ("tumour", 1)}
    assert voxels[0, 0, 0] == 1 and voxels[3, 2, 1] == 2 and voxels[1, 1, 1] == 0
    assert payload["selector"] == {"space": "voxel", "frameOfReference": "series"}


def test_a_mask_in_another_axis_order_is_turned_onto_the_series(tmp_path: Path) -> None:
    # The same voxels stored k, j, i with the first axis reversed: another index order only.
    stored = np.flip(np.transpose(mask_values(), (2, 1, 0)), axis=0)
    target = Geometry.from_json(GEOMETRY)
    affine = np.array(target.ras_affine())
    linear = affine[:3, :3]
    # index order (k, j, i), k reversed: column 0 is -k, starting at the last k.
    columns = np.stack([-linear[:, 2], linear[:, 1], linear[:, 0]], axis=1)
    origin = affine[:3, 3] + linear[:, 2] * (target.dimensions[2] - 1)
    turned = np.eye(4)
    turned[:3, :3] = columns
    turned[:3, 3] = origin
    save_nifti(tmp_path / "labels/case-001.nii.gz", stored, turned)
    job = patient_job(tmp_path, ["anatomy"], series=[volume_series()])
    import_annotations(job, plan(tmp_path, LABELMAP))
    voxels, _ = posted_mask(job)
    assert voxels[0, 0, 0] == 1 and voxels[3, 2, 1] == 2


def test_a_mask_off_the_series_is_refused_unless_its_shape_is_trusted(tmp_path: Path) -> None:
    shifted = ras(GEOMETRY)
    shifted[0, 3] += 10
    save_nifti(tmp_path / "labels/case-001.nii.gz", mask_values(), shifted)
    job = patient_job(tmp_path, ["anatomy"], series=[volume_series()])
    with pytest.raises(PlanError, match="shifted"):
        import_annotations(job, plan(tmp_path, LABELMAP))
    trusted = patient_job(tmp_path, ["anatomy"], series=[volume_series()])
    import_annotations(trusted, plan(tmp_path, {**LABELMAP, "geometry": "shape"}))
    voxels, _ = posted_mask(trusted)
    assert voxels[0, 0, 0] == 1


def test_an_unknown_value_fails_and_a_missing_file_is_counted(tmp_path: Path) -> None:
    save_nifti(tmp_path / "labels/case-001.nii.gz", mask_values(), ras(GEOMETRY))
    job = patient_job(tmp_path, ["anatomy"], series=[volume_series()])
    strict = {key: value for key, value in LABELMAP.items() if key != "ignore"}
    with pytest.raises(PlanError, match=r"values \[7\]"):
        import_annotations(job, plan(tmp_path, strict))
    other = patient_job(tmp_path, ["anatomy"], series=[volume_series()], pseudonym="case-002")
    counts = import_annotations(other, plan(tmp_path, LABELMAP))
    assert (counts["anatomy"].posted, counts["anatomy"].missing) == (0, 1)
    with pytest.raises(PlanError, match="no file"):
        import_annotations(other, plan(tmp_path, {**LABELMAP, "required": True}))


def test_placeholders_never_leave_the_root(tmp_path: Path) -> None:
    job = patient_job(tmp_path, ["anatomy"], series=[volume_series()], pseudonym="..")
    with pytest.raises(PlanError, match="cannot name a file"):
        import_annotations(job, plan(tmp_path, LABELMAP))
    starred = patient_job(tmp_path, ["anatomy"], series=[volume_series()], pseudonym="*")
    save_nifti(tmp_path / "labels/case-001.nii.gz", mask_values(), ras(GEOMETRY))
    # A pseudonym is a literal: "*" matches no other patient's file.
    assert import_annotations(starred, plan(tmp_path, LABELMAP))["anatomy"].posted == 0


def test_shapes_from_labelme_and_geojson_on_the_named_picture(tmp_path: Path) -> None:
    (tmp_path / "case-001").mkdir()
    (tmp_path / "case-001/front.json").write_text(
        json.dumps(
            {
                "shapes": [
                    {"label": "11", "points": [[0, 0], [2, 0], [2, 2]], "shape_type": "polygon"},
                    {"label": "21", "points": [[1, 1], [3, 2]], "shape_type": "rectangle"},
                    {"label": "99", "points": [[0, 0], [1, 0], [1, 1]], "shape_type": "polygon"},
                ]
            }
        )
    )
    (tmp_path / "case-001/side.geojson").write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "MultiPolygon",
                            "coordinates": [[[[0, 0], [1, 0], [1, 1], [0, 0]]]],
                        },
                        "properties": {"classification": {"name": "11"}},
                    }
                ],
            }
        )
    )
    series = [picture_series("front", "front"), picture_series("side", "side")]
    job = patient_job(tmp_path, ["teeth", "boxes"], series=series)
    teeth = {
        "id": "teeth",
        "type": "ygg.geometry.polygon@1",
        "file": "{patient}/{series}.json",
        "labels": {"11": "tooth-11", "21": "tooth-21"},
        "ignore": ["99"],
    }
    boxes = {
        "id": "boxes",
        "type": "ygg.geometry.box@1",
        "file": "{patient}/{series}.geojson",
        "label": "classification.name",
        "labels": {"11": "tooth-11"},
        "origin": "center",
    }
    counts = import_annotations(job, plan(tmp_path, teeth, boxes))
    assert (counts["teeth"].posted, counts["boxes"].posted) == (2, 1)
    polygon, rectangle, box = job.output_annotations
    assert polygon.target == {"kind": "asset", "id": "front-a"}
    assert polygon.payload["body"] == {"label": "tooth-11"}
    # Corner-origin pixels become pixel centres; rings are closed.
    assert polygon.payload["selector"] == {
        "space": "pixel",
        "geometry": {
            "type": "Polygon",
            "coordinates": [[[-0.5, -0.5], [1.5, -0.5], [1.5, 1.5], [-0.5, -0.5]]],
        },
    }
    assert rectangle.payload["selector"]["geometry"]["coordinates"][0][2] == [2.5, 1.5]
    assert box.target == {"kind": "asset", "id": "side-a"}
    assert box.payload["selector"]["geometry"] == {"type": "Box", "min": [0, 0], "max": [1, 1]}


def test_a_picture_mask_is_posted_on_the_picture(tmp_path: Path) -> None:
    pixels = np.zeros((3, 5), dtype=np.uint8)  # rows, columns
    pixels[2, 4] = 255
    (tmp_path / "masks").mkdir()
    Image.fromarray(pixels).save(tmp_path / "masks/case-001.png")
    job = patient_job(tmp_path, ["photo-mask"], series=[picture_series("photo", "photo")])
    output = {
        "id": "photo-mask",
        "type": "ygg.segmentation.labelmap@1",
        "file": "masks/{patient}.png",
        "labels": {"255": "lesion"},
    }
    import_annotations(job, plan(tmp_path, output))
    (annotation,) = job.output_annotations
    (asset,) = job.output_assets
    assert annotation.target == {"kind": "asset", "id": "photo-a"}
    assert annotation.payload["selector"] == {"space": "pixel"}
    raw = asset.source.read_bytes() if isinstance(asset.source, Path) else asset.source
    labelmap = read_labelmap(raw, Geometry.pixel(5, 3))
    # Voxel [x, y, 0], x fastest: pixel column 4, row 2.
    assert labelmap.voxels[4 + 5 * 2] == 1 and labelmap.counts() == {1: 1}


def test_labels_numbers_and_reports_from_tables_and_files(tmp_path: Path) -> None:
    (tmp_path / "labels.csv").write_text(
        "case,grade,findings,age\ncase-001,High,caries; crown,47\ncase-002,Low,,\n",
        encoding="utf-8",
    )
    (tmp_path / "reports").mkdir()
    (tmp_path / "reports/case-001_a.txt").write_text("First part.\n", encoding="utf-8")
    (tmp_path / "reports/case-001_b.txt").write_text("Second part.", encoding="utf-8")
    job = patient_job(tmp_path, ["grade", "findings", "age", "report"], series=[volume_series()])
    outputs: list[dict[str, Any]] = [
        {
            "id": "grade",
            "type": "ygg.classification.single@1",
            "table": "labels.csv",
            "key": "case",
            "column": "grade",
            "choices": {"High": "high", "Low": "low"},
        },
        {
            "id": "findings",
            "type": "ygg.classification.multi@1",
            "table": "labels.csv",
            "key": "case",
            "column": "findings",
            "separator": ";",
            "choices": {"caries": "caries", "crown": "crown"},
        },
        {
            "id": "age",
            "type": "ygg.value.number@1",
            "table": "labels.csv",
            "key": "case",
            "column": "age",
        },
        {
            "id": "report",
            "type": "ygg.value.text@1",
            "file": "reports/{patient}_*.txt",
            "join": "\n\n",
        },
    ]
    import_annotations(job, plan(tmp_path, *outputs))
    bodies = {a.output: (a.target, a.payload["body"]) for a in job.output_annotations}
    patient = {"kind": "patient", "id": "p"}
    assert bodies == {
        "grade": (patient, {"choice": "high"}),
        "findings": (patient, {"choices": ["caries", "crown"]}),
        "age": (patient, {"value": 47.0}),
        "report": (patient, {"text": "First part.\n\nSecond part."}),
    }
    unjoined = {key: value for key, value in outputs[3].items() if key != "join"}
    with pytest.raises(PlanError, match="no join"):
        import_annotations(job, plan(tmp_path, unjoined))


def test_plans_are_checked_and_give_their_descriptor(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(PlanError, match="not importable"):
        plan(tmp_path, {"id": "x", "type": "ygg.geometry.cobb@1", "file": "x"})
    with pytest.raises(PlanError, match="labels"):
        plan(tmp_path, {"id": "x", "type": "ygg.segmentation.labelmap@1", "file": "x"})
    with pytest.raises(PlanError, match="column"):
        plan(tmp_path, {"id": "x", "type": "ygg.value.text@1", "table": "t.csv"})

    # A target fills its own level's placeholder and those under it, never one above: a
    # series-level job holds the series alone, so {patient} would fail in every job.
    def at(level: str, output: dict[str, Any]) -> Plan:
        return Plan.parse(
            {
                "root": str(tmp_path),
                "level": level,
                "modalities": ["ygg.volume@1"],
                "outputs": [output],
            }
        )

    with pytest.raises(PlanError, match=r"\{patient\} has no value at level series"):
        at("series", {**LABELMAP, "file": "labels/{patient}.nii.gz"})
    assert at("series", {**LABELMAP, "file": "labels/{series}.nii.gz"}).level == "series"
    assert at("patient", {**LABELMAP, "file": "{patient}/{study}/{series}.nii.gz"}).outputs
    # A table's key column is matched against {patient} unless the plan says otherwise.
    text = {"id": "x", "type": "ygg.value.text@1", "table": "t.csv", "column": "c"}
    with pytest.raises(PlanError, match=r"\{patient\} has no value at level study"):
        at("study", text)
    assert at("study", {**text, "match": "{study}"}).outputs
    document = {
        "name": "My dataset labels",
        "root": ".",
        "level": "patient",
        "modalities": ["ygg.volume@1"],
        "outputs": [LABELMAP],
    }
    (tmp_path / "plan.json").write_text(json.dumps(document), encoding="utf-8")
    assert main(["descriptor", str(tmp_path / "plan.json")]) == 0
    descriptor = json.loads(capsys.readouterr().out)
    assert descriptor["id"] == "ygg.import.my-dataset-labels"
    assert descriptor["inputs"] == {"level": "patient", "modalities": ["ygg.volume@1"]}
    assert descriptor["outputs"] == [{"id": "anatomy", "type": "ygg.segmentation.labelmap@1"}]
    assert Plan.load(tmp_path / "plan.json").root == tmp_path.resolve()


def test_metadata_only_marks_the_function_and_keeps_bytes_unread(tmp_path: Path) -> None:
    @metadata_only
    def function(job: Job) -> None:
        pass

    assert getattr(function, METADATA_ONLY) is True
    picture = picture_series("photo", "photo").assets[0]
    with pytest.raises(ValueError, match="metadata_only"):
        picture.read_bytes()
