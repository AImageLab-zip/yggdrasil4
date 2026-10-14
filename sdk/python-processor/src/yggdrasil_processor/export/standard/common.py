"""What the standard exporters share: reports, label numbering, masks as arrays, the choice of
one annotation per target."""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from ...labelmap import Geometry, LabelmapError, read_labelmap
from ..native import dumps
from ..plugins import AnnotationInfo, ExportView, Output

if TYPE_CHECKING:
    import numpy as np
    import numpy.typing as npt

__all__ = [
    "LabelmapUse",
    "Numbering",
    "Report",
    "choose",
    "mask_array",
    "numbering",
]

_STATUS_RANK = {"accepted": 0, "submitted": 1, "proposal": 2, "draft": 3, "rejected": 4}
_ALNUM = re.compile(r"[^A-Za-z0-9]+")


def alnum(text: str, fallback: str = "x") -> str:
    """Letters and digits only (BIDS labels, nnU-Net dataset names)."""
    return _ALNUM.sub("", text) or fallback


@dataclass
class Report:
    """``<format>/yggdrasil-report.json``: what a format holds and what it left out, and why."""

    format: str
    written: int = 0
    skipped: list[dict[str, str]] = field(default_factory=list)

    def skip(self, kind: str, object_id: str, reason: str) -> None:
        self.skipped.append({"kind": kind, "id": object_id, "reason": reason})

    async def write(self, out: Output, notes: Sequence[str] = ()) -> None:
        document: dict[str, Any] = {
            "format": self.format,
            "written": self.written,
            "skipped": sorted(self.skipped, key=lambda s: (s["kind"], s["id"])),
        }
        if notes:
            document["notes"] = list(notes)
        await out.add(f"{self.format}/yggdrasil-report.json", dumps(document))


@dataclass(frozen=True)
class LabelmapUse:
    """A labelmap annotation an exporter writes: its mask and its (selected) segments."""

    id: str
    task: str
    target: tuple[str, str]
    mask: str
    segments: tuple[tuple[int, str], ...]
    """``(value, label)`` of the selected labels."""
    reader: str
    status: str
    consensus: bool
    created: str

    @classmethod
    def of(cls, annotation: AnnotationInfo) -> LabelmapUse | None:
        body = annotation.body
        mask = body.get("mask")
        if not isinstance(mask, Mapping) or not isinstance(mask.get("asset"), str):
            return None
        segments = tuple(
            sorted(
                (int(s["value"]), str(s["label"]))
                for s in body.get("segments") or []
                if isinstance(s, Mapping)
                and isinstance(s.get("value"), int)
                and not isinstance(s.get("value"), bool)
                and "label" in s
            )
        )
        return cls(
            annotation.id,
            annotation.task,
            annotation.target,
            str(mask["asset"]),
            segments,
            annotation.reader,
            annotation.status,
            bool(annotation.envelope.get("consensus")),
            str(annotation.envelope.get("created") or ""),
        )


def choose(uses: Iterable[LabelmapUse]) -> LabelmapUse:
    """The one annotation of a target that formats holding a single label per image take: a
    recorded consensus, else the best status (accepted, submitted, …), then the earliest, then
    the lowest ID. The native layout keeps every reader's."""
    return min(
        uses,
        key=lambda u: (not u.consensus, _STATUS_RANK.get(u.status, 9), u.created, u.id),
    )


@dataclass(frozen=True)
class Numbering:
    """A task's selected labels, numbered 1 to n in the manifest's order."""

    labels: tuple[tuple[str, str], ...]
    """``(label ID, name)`` in number order (number = index + 1)."""
    codes: Mapping[str, Mapping[str, Any]]
    """Each label's ``OntologyCode``, when it has one."""

    def number(self, label: str) -> int | None:
        for n, (label_id, _) in enumerate(self.labels, 1):
            if label_id == label:
                return n
        return None

    def values(self, use: LabelmapUse) -> dict[int, int]:
        """The mask's values to their numbers (values of unselected labels map to 0)."""
        out = {}
        for value, label in use.segments:
            number = self.number(label)
            if number is not None:
                out[value] = number
        return out


def numbering(view: ExportView, task: str, uses: Iterable[LabelmapUse]) -> Numbering:
    """The labels of ``task`` that the selection keeps and some annotation uses, in the order
    the manifest lists them; names are unique (a repeated name gets its ID appended)."""
    used = {label for use in uses for _, label in use.segments}
    selected = view.selected_labels(task)
    terms = [
        t
        for t in view.terms(task, "labels")
        if t["id"] in used and (selected is None or t["id"] in selected)
    ]
    known = {t["id"] for t in terms}
    # Labels a manifest version no longer lists keep their ID as name, after the known ones.
    terms += [
        {"id": label, "name": label}
        for label in sorted(used - known)
        if selected is None or label in selected
    ]
    names: set[str] = set()
    labels = []
    for term in terms:
        name = str(term["name"])
        if name in names or name == "background":
            name = f"{name} ({term['id']})"
        names.add(name)
        labels.append((str(term["id"]), name))
    codes = {str(t["id"]): t["code"] for t in terms if isinstance(t.get("code"), Mapping)}
    return Numbering(tuple(labels), codes)


def mask_array(
    plaintext: bytes, geometry: Geometry | None, values: Mapping[int, int]
) -> npt.NDArray[np.uint16]:
    """A labelmap's voxels as an array ``[k, j, i]`` (frames of rows of columns), each value
    mapped through ``values`` (others to 0). Raises :class:`LabelmapError`."""
    import numpy as np

    labelmap = read_labelmap(plaintext, geometry)
    i, j, k = labelmap.geometry.dimensions
    dtype = np.dtype("<u2") if labelmap.datatype == "uint16" else np.dtype("u1")
    raw = np.frombuffer(labelmap.voxels, dtype=dtype).reshape((k, j, i))
    table = np.zeros(65536 if labelmap.datatype == "uint16" else 256, dtype=np.uint16)
    for value, number in values.items():
        if 0 <= value < table.size:
            table[value] = number
    mapped: npt.NDArray[np.uint16] = table[raw]
    return mapped


def affine_lps(geometry: Geometry) -> list[list[float]]:
    """The 4x4 affine from array indices ``[k, j, i]`` to LPS millimetres."""
    (r, c, n), (si, sj, sk) = geometry.direction, geometry.spacing
    rows = [[n[a] * sk, c[a] * sj, r[a] * si, geometry.origin[a]] for a in range(3)]
    return [*rows, [0.0, 0.0, 0.0, 1.0]]


def to_lps(geometry: Geometry, index: Sequence[float]) -> list[float]:
    """Voxel coordinates ``[i, j, k]`` to LPS millimetres."""
    return [
        geometry.origin[r]
        + sum(float(index[a]) * geometry.spacing[a] * geometry.direction[a][r] for a in range(3))
        for r in range(3)
    ]


def labelmap_error(error: Exception) -> str:
    if isinstance(error, LabelmapError):
        return f"the mask is not a valid labelmap: {error}"
    return f"{type(error).__name__}: {error}"


def json_line(row: Mapping[str, Any]) -> bytes:
    return (json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
