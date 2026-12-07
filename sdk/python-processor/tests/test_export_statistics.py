"""The statistics report (``statistics-report``): the agreement measures against the published
values the web app's own tests used (``apps/web/src/stats/metrics.test.ts`` until 1.68.0), and
the exporter on a small export with several readers."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Any

import numpy as np
import pytest

from yggdrasil_processor.export.plugins import AnnotationInfo, AssetInfo, EntityInfo, Output
from yggdrasil_processor.export.standard import agreement as m
from yggdrasil_processor.export.standard.statistics import (
    StatisticsExporter,
    polygon_mask,
)
from yggdrasil_processor.labelmap import Geometry, write_labelmap


def ratings_of(counts: list[int]) -> list[str]:
    return [f"c{c + 1}" for c, count in enumerate(counts) for _ in range(count)]


# --- The measures -------------------------------------------------------------------------------


def test_cohen_kappa() -> None:
    a = ["yes"] * 25 + ["no"] * 25
    b = ["yes"] * 20 + ["no"] * 5 + ["yes"] * 10 + ["no"] * 15
    assert m.cohen_kappa(a, b) == pytest.approx(0.4, abs=1e-10)
    a = ["negative", "positive", "negative", "neutral", "positive"]
    b = ["negative", "positive", "neutral", "neutral", "positive"]
    assert m.cohen_kappa(a, b) == pytest.approx(0.7058823529411764, abs=1e-12)
    assert m.cohen_kappa(["a", "a"], ["a", "a"]) is None
    assert m.cohen_kappa(["a"], ["b"]) is None
    assert m.cohen_kappa([1, 2], [2, 1]) == pytest.approx(-1, abs=1e-12)


def test_fleiss_kappa() -> None:
    table = [
        [0, 0, 0, 0, 14],
        [0, 2, 6, 4, 2],
        [0, 0, 3, 5, 6],
        [0, 3, 9, 2, 0],
        [2, 2, 8, 1, 1],
        [7, 7, 0, 0, 0],
        [3, 2, 6, 3, 0],
        [2, 5, 3, 2, 2],
        [6, 5, 2, 1, 0],
        [0, 2, 2, 3, 7],
    ]
    assert m.fleiss_kappa([ratings_of(row) for row in table]) == pytest.approx(
        0.20993070442195522, abs=1e-12
    )
    assert m.fleiss_kappa([["a", "a"], ["b", "b"], ["a", "b"], ["c"]]) == pytest.approx(1 / 3)
    assert m.fleiss_kappa([["a", "a"]]) is None
    assert m.fleiss_kappa([["a", "a"], ["a", "a"]]) is None


OBSERVERS: list[list[int | None]] = [
    [1, 2, 3, 3, 2, 1, 4, 1, 2, None, None, None],
    [1, 2, 3, 3, 2, 2, 4, 1, 2, 5, None, 3],
    [None, 3, 3, 3, 2, 3, 4, 2, 2, 5, 1, None],
    [1, 2, 3, 3, 2, 4, 4, 1, 2, 5, 1, None],
]
UNITS = [[row[u] for row in OBSERVERS if row[u] is not None] for u in range(12)]


def test_krippendorff_alpha() -> None:
    assert m.krippendorff_alpha(UNITS, "nominal") == pytest.approx(0.743, abs=5e-4)
    named = [[str(v) for v in unit] for unit in UNITS]
    assert m.krippendorff_alpha(named, "ordinal", ["1", "2", "3", "4", "5"]) == pytest.approx(
        0.815, abs=5e-4
    )
    assert m.krippendorff_alpha(UNITS, "interval") == pytest.approx(0.849, abs=5e-4)
    assert m.krippendorff_alpha([[1], [2]], "nominal") is None
    assert m.krippendorff_alpha([[1, 1], [1, 1]], "interval") is None
    assert m.krippendorff_alpha([["a", "a"], ["a", "a"]], "nominal") is None


SHROUT_FLEISS = [
    [9, 2, 5, 8],
    [6, 1, 3, 2],
    [8, 4, 6, 8],
    [7, 1, 2, 6],
    [10, 5, 6, 9],
    [6, 2, 4, 7],
]


def test_icc() -> None:
    result = m.icc(SHROUT_FLEISS)
    assert result is not None
    assert result.icc1 == pytest.approx(0.165742, abs=5e-6)
    assert result.icc2 == pytest.approx(0.289764, abs=5e-6)
    assert result.icc3 == pytest.approx(0.714841, abs=5e-6)
    assert m.icc_one_way(SHROUT_FLEISS) == pytest.approx(0.165742, abs=5e-6)
    groups: list[list[float]] = [[1, 3], [4, 6], [7, 9, 9.5]]
    grand = 39.5 / 7
    msb = (2 * (2 - grand) ** 2 + 2 * (5 - grand) ** 2 + 3 * (25.5 / 3 - grand) ** 2) / 2
    msw = (2 + 2 + ((7 - 8.5) ** 2 + (9 - 8.5) ** 2 + (9.5 - 8.5) ** 2)) / (7 - 3)
    k0 = (7 - 17 / 7) / 2
    assert m.icc_one_way(groups) == pytest.approx((msb - msw) / (msb + (k0 - 1) * msw), abs=1e-12)
    assert m.icc([[1, 2]]) is None
    assert m.icc_one_way([[1, 2], [3]]) is None


def test_dice_and_iou() -> None:
    assert m.dice(m.Overlap(10, 10, 5)) == 0.5
    assert m.iou(m.Overlap(10, 10, 5)) == pytest.approx(1 / 3)
    assert m.dice(m.Overlap(4, 0, 0)) == 0
    assert m.dice(m.Overlap(0, 0, 0)) is None
    assert m.iou(m.Overlap(0, 0, 0)) is None
    assert m.mean_of([1, None, 0]) == 0.5
    assert m.mean_of([None]) is None


def test_polygon_mask() -> None:
    # A 4 x 3 box of pixel centres 1..4, 1..3; a hole by the even-odd rule.
    square = [[(0.5, 0.5), (4.5, 0.5), (4.5, 3.5), (0.5, 3.5)]]
    mask = polygon_mask([square], (0, 0, 6, 5))
    assert int(mask.sum()) == 12 and mask[1, 1] and not mask[0, 0]
    holed = [square[0], [(1.5, 1.5), (2.5, 1.5), (2.5, 2.5), (1.5, 2.5)]]
    assert int(polygon_mask([holed], (0, 0, 6, 5)).sum()) == 11


# --- The exporter ---------------------------------------------------------------------------------


class View:
    """What the exporter asks of an export: a manifest, mask plaintexts, nothing else."""

    export_id = "01900000-0000-7000-8000-000000000001"
    created = datetime(2026, 12, 7, tzinfo=timezone.utc)
    project: Mapping[str, str] = {"id": "p", "slug": "p", "title": "Teeth"}

    def __init__(self, tasks: dict[str, dict[str, Any]], masks: dict[str, bytes]) -> None:
        self.tasks = tasks
        self.masks = masks

    def task(self, task_id: str) -> Mapping[str, Any]:
        return self.tasks.get(task_id, {})

    def terms(self, task_id: str, key: str = "labels") -> list[dict[str, Any]]:
        return [
            {"id": t["id"], "name": t.get("name", t["id"])}
            for t in self.tasks.get(task_id, {}).get(key, [])
        ]

    def text(self, value: Any) -> str | None:
        return value if isinstance(value, str) else None

    def selected_labels(self, task_id: str) -> set[str] | None:
        return None

    def geometry(self, series_id: str) -> Geometry | None:
        return None

    async def read(self, asset_id: str) -> bytes:
        return self.masks[asset_id]

    async def run(self, function: Any, *args: Any) -> Any:
        return function(*args)

    def check(self) -> None:
        pass


def annotation(
    task: str,
    type_: str,
    asset: str,
    reader: str,
    payload: dict[str, Any],
    *,
    id_: str,
    status: str = "submitted",
    derived: list[str] | None = None,
) -> AnnotationInfo:
    provenance: dict[str, Any] = {}
    if derived:
        provenance["derivedFrom"] = derived
    return AnnotationInfo(
        {
            "id": id_,
            "task": f"{task}@1",
            "type": type_,
            "target": {"kind": "asset", "id": asset},
            "status": status,
            "provenance": provenance,
        },
        payload,
        reader,
    )


def polygon(label: str, x0: float, y0: float, x1: float, y1: float) -> dict[str, Any]:
    ring = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
    return {
        "body": {"label": label},
        "selector": {"space": "pixel", "geometry": {"type": "Polygon", "coordinates": [ring]}},
    }


def run_report(
    exporter: StatisticsExporter, view: View, annotations: list[AnnotationInfo], assets: int
) -> dict[str, bytes]:
    written: dict[str, bytes] = {}

    async def add(path: str, data: bytes, compress: bool) -> None:
        written[path] = data

    async def stream(path: str, chunks: Any, compress: bool) -> None:
        written[path] = b"".join(chunks)

    exporter.entity(view, EntityInfo("patient", "p1", None, {}, site="s"))  # type: ignore[arg-type]
    for item in annotations:
        exporter.annotation(view, item)  # type: ignore[arg-type]
    for n in range(assets):
        exporter.asset(
            view,  # type: ignore[arg-type]
            AssetInfo(f"a{n}", "s1", {"image": {"width": 8, "height": 6}}, 1, f"a{n}.png", False),
        )
    for mask in view.masks:
        exporter.asset(view, AssetInfo(mask, "s1", None, 1, f"{mask}.nii.gz", True))  # type: ignore[arg-type]
    asyncio.run(exporter.write(view, Output(["statistics-report"], add, stream)))  # type: ignore[arg-type]
    return written


def test_report_of_several_readers() -> None:
    single = "ygg.classification.single@1"
    tasks: dict[str, dict[str, Any]] = {
        "grade": {"name": "Grade", "options": [{"id": "low"}, {"id": "high"}]},
        "size": {"name": "Size"},
        "teeth": {"name": "Teeth", "labels": [{"id": "11", "name": "Tooth 11"}]},
        "regions": {"name": "Regions", "labels": [{"id": "sky"}, {"id": "sea"}]},
    }
    first = np.zeros((1, 6, 8), dtype=np.uint8)
    first[0, :2, :] = 1
    second = np.zeros((1, 6, 8), dtype=np.uint8)
    second[0, :1, :] = 1
    masks = {
        "m1": write_labelmap(Geometry.pixel(8, 6), first.tobytes()),
        "m2": write_labelmap(Geometry.pixel(8, 6), second.tobytes()),
    }
    view = View(tasks, masks)
    grades = [("low", "low"), ("high", "high"), ("low", "high"), ("high", "high")]
    items: list[AnnotationInfo] = []
    for n, (a, b) in enumerate(grades):
        items.append(
            annotation("grade", single, f"a{n}", "user-1", {"body": {"choice": a}}, id_=f"g{n}a")
        )
        items.append(
            annotation("grade", single, f"a{n}", "user-2", {"body": {"choice": b}}, id_=f"g{n}b")
        )
    items.append(
        annotation(
            "grade",
            single,
            "a0",
            "processor-x",
            {"body": {"choice": "low"}},
            id_="gp",
            status="proposal",
        )
    )
    for n, (x, y) in enumerate([(1.0, 1.5), (3.0, 3.0), (5.0, 4.0)]):
        items.append(
            annotation(
                "size",
                "ygg.value.number@1",
                f"a{n}",
                "user-1",
                {"body": {"value": x}},
                id_=f"s{n}a",
            )
        )
        items.append(
            annotation(
                "size",
                "ygg.value.number@1",
                f"a{n}",
                "user-2",
                {"body": {"value": y}},
                id_=f"s{n}b",
            )
        )
    # Two readers outline tooth 11: 4 x 3 and 4 x 2 pixels of the same box; a dataset's copy.
    items.append(
        annotation(
            "teeth",
            "ygg.geometry.polygon@1",
            "a0",
            "dataset-IOP",
            polygon("11", 0.5, 0.5, 4.5, 3.5),
            id_="td",
        )
    )
    items.append(
        annotation(
            "teeth",
            "ygg.geometry.polygon@1",
            "a0",
            "user-1",
            polygon("11", 0.5, 0.5, 4.5, 3.5),
            id_="t1",
            derived=["td"],
        )
    )
    items.append(
        annotation(
            "teeth",
            "ygg.geometry.polygon@1",
            "a0",
            "user-2",
            polygon("11", 0.5, 0.5, 4.5, 2.5),
            id_="t2",
        )
    )
    labelmap = "ygg.segmentation.labelmap@1"
    for reader, mask, id_ in (("user-1", "m1", "r1"), ("user-2", "m2", "r2")):
        items.append(
            annotation(
                "regions",
                labelmap,
                "a0",
                reader,
                {
                    "body": {"mask": {"asset": mask}, "segments": [{"value": 1, "label": "sky"}]},
                    "selector": {"space": "pixel"},
                },
                id_=id_,
            )
        )
    written = run_report(StatisticsExporter(frozenset({"statistics-report"})), view, items, 4)
    report = json.loads(written["statistics-report/report.json"])
    tasks_out = {task["id"]: task for task in report["tasks"]}

    grade = {row["measure"]: row["value"] for row in tasks_out["grade"]["agreement"]}
    pairs_a = [a for a, _ in grades]
    pairs_b = [b for _, b in grades]
    assert grade["meanCohenKappa"] == pytest.approx(m.cohen_kappa(pairs_a, pairs_b))
    assert grade["fleissKappa"] == pytest.approx(m.fleiss_kappa([[a, b] for a, b in grades]))
    assert grade["allAgree"] == pytest.approx(3 / 4)
    human = {row["measure"]: row for row in tasks_out["grade"]["humanAi"]}
    assert human["equalShare"]["value"] == 1.0 and human["equalShare"]["items"] == 2

    size = {row["measure"]: row["value"] for row in tasks_out["size"]["agreement"]}
    table = [[1.0, 1.5], [3.0, 3.0], [5.0, 4.0]]
    expected = m.icc(table)
    assert expected is not None
    assert size["icc2"] == pytest.approx(expected.icc2)
    assert size["krippendorffAlpha"] == pytest.approx(m.krippendorff_alpha(table, "interval"))

    teeth = tasks_out["teeth"]
    dice = next(r for r in teeth["agreement"] if r["measure"] == "dice" and r.get("label") == "11")
    assert dice["value"] == pytest.approx(2 * 8 / (12 + 8))
    assert {r["from"]: r["unchanged"] for r in teeth["corrections"]} == {"dataset": 1}
    labels = {label["id"]: label for label in teeth["labels"]}
    assert labels["11"]["count"] == 2 and labels["11"]["name"] == "Tooth 11"

    regions = tasks_out["regions"]
    sky = next(
        r for r in regions["agreement"] if r["measure"] == "dice" and r.get("label") == "sky"
    )
    assert sky["value"] == pytest.approx(2 * 8 / (16 + 8))
    assert {label["id"]: label["count"] for label in regions["labels"]}["sky"] == 2

    assert written["statistics-report/agreement.csv"].startswith(
        b"task,measure,label,value,items\n"
    )
    assert b"Tooth 11" in written["statistics-report/report.html"]
    assert "2 readers annotated" in report["methods"]
