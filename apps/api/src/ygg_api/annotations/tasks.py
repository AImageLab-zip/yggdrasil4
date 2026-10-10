"""Tasks as the published manifests define them.

Annotations name their task as `task@version` (specs/README.md): the task as that manifest
version defines it. Published versions never change, so their parsed documents are cached.
"""

import json
import uuid
from collections import OrderedDict
from collections.abc import Mapping
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.annotations.models import TargetKind
from ygg_api.projects.models import ManifestVersion

type Json = Any

LEVEL_TARGETS: Mapping[str, TargetKind] = {
    "patient": TargetKind.PATIENT,
    "study": TargetKind.STUDY,
    "series": TargetKind.SERIES,
    "asset": TargetKind.ASSET,
    "region": TargetKind.ANNOTATION,
}
"""What one annotation of a task at each level targets."""

IDENTITY = ("type", "level", "modality", "regionOf")
"""The members that make a task what its annotations are about. A version that changes one of
them for a task in use would orphan its annotations, as removing the task would."""

SEVERAL_PREFIX = "ygg.geometry."
"""Types whose annotations are one shape each (`ygg.geometry.*`): a reader may keep several live
annotations of such a task on one target. Every other type has one per task, target and reader."""


def several(type_ref: str) -> bool:
    """Whether a reader may keep several live annotations of a task of this type on one target."""
    return type_ref.startswith(SEVERAL_PREFIX)


def answerable_region(type_ref: str) -> bool:
    """Whether the task panel answers a region-level task of this type as a field (WP-55): not a
    shape (`ygg.geometry.*`) or a labelmap drawn on a region, which it does not offer."""
    return not several(type_ref) and not type_ref.startswith("ygg.segmentation.")


_CACHE_SIZE = 64
_cache: OrderedDict[tuple[uuid.UUID, int], Json] = OrderedDict()


async def manifest(db: AsyncSession, project_id: uuid.UUID, version: int) -> Json | None:
    """The parsed manifest ``version`` of a project, or None if it was never published.

    Callers must not change the document: it is shared.
    """
    key = (project_id, version)
    if (found := _cache.get(key)) is not None:
        _cache.move_to_end(key)
        return found
    row = await db.get(ManifestVersion, (project_id, version))
    if row is None:
        return None
    document = json.loads(row.document)
    _cache[key] = document
    if len(_cache) > _CACHE_SIZE:
        _cache.popitem(last=False)
    return document


async def manifest_text(db: AsyncSession, project_id: uuid.UUID, version: int) -> str | None:
    """The exact JSON text of manifest ``version`` as published (its UTF-8 bytes are what the
    signed log's ``manifest`` record hashes), or None if it was never published."""
    row = await db.get(ManifestVersion, (project_id, version))
    return None if row is None else row.document.decode("utf-8")


def tasks_of(document: Json | None) -> dict[str, Json]:
    """The tasks of a manifest by ID, in manifest order."""
    if document is None:
        return {}
    return {task["id"]: task for task in document.get("tasks", [])}


def same_identity(task: Json, other: Json) -> bool:
    return all(task.get(key) == other.get(key) for key in IDENTITY)


def parse_ref(ref: str) -> tuple[str, int]:
    """`tumor-seg@3` → (`tumor-seg`, 3); the pattern was checked already."""
    task_id, _, version = ref.rpartition("@")
    return task_id, int(version)
