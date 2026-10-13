"""What a job reads: the objects under its targets that its processor's descriptor asks for.

For each target, at the descriptor's input level (patient, study or series):

- the target itself, and its live studies and series below it, series only of the descriptor's
  modality plugins;
- the complete, live source assets of those series;
- the live annotations lying in the target whose type and status the descriptor's `annotations`
  name (only `accepted` when it names no status), at their current revision, and the complete,
  live derived assets those revisions reference.

Each target must already have every annotation the descriptor requires. A processor of
interaction mode `transcribe` (WP-92) reads nothing: its sessions only check their target. For
per-job access the triggering client grants exactly these objects' keys, each for the epoch of
the object's current key (the epoch its `object-key-grant` binds, specs/ygg1 §6.1). Everything
here reads plaintext columns only.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.annotations.models import Annotation, AnnotationRevision, TargetKind
from ygg_api.data.models import Asset, AssetRole, AssetState, Patient, Series, Study
from ygg_api.data.rows import scoped
from ygg_api.errors import InvalidParam, ProblemError
from ygg_api.processors.models import InputKind
from ygg_api.processors.schema import JobTarget
from ygg_api.projects.authz import ProjectAccess

MAX_INPUTS = 100_000
MAX_ERRORS = 100

_MODELS: dict[str, type[Patient] | type[Study] | type[Series]] = {
    "patient": Patient,
    "study": Study,
    "series": Series,
}


@dataclass(frozen=True)
class InputRef:
    kind: InputKind
    id: uuid.UUID
    epoch: int
    """The epoch of the object's current key."""
    revision: int | None = None
    """For annotations, the revision the job reads."""


def transcribes(descriptor: dict[str, Any]) -> bool:
    """Whether the processor runs `transcribe` sessions, which read no inputs (api-v1 §6.3)."""
    interaction = descriptor.get("interaction")
    return isinstance(interaction, dict) and interaction.get("mode") == "transcribe"


def _unknown(indexes: Sequence[int], slug: str, detail: str) -> ProblemError:
    errors = [
        InvalidParam(pointer=f"/body/targets/{index}", detail=detail, code=slug)
        for index in indexes[:MAX_ERRORS]
    ]
    return ProblemError(422, slug, detail, errors=errors)


async def collect(
    db: AsyncSession, access: ProjectAccess, descriptor: dict[str, Any], targets: list[JobTarget]
) -> tuple[uuid.UUID, list[InputRef]]:
    """The site of the targets and every object the job reads, or a 422 problem."""
    inputs = descriptor["inputs"]
    level: str = inputs["level"]
    modalities = set(inputs["modalities"])
    wrong = [index for index, target in enumerate(targets) if target.kind != level]
    if wrong:
        raise _unknown(wrong, "invalid-target", f"The processor runs on {level} targets.")

    model = _MODELS[level]
    ids = [target.id for target in targets]
    rows = {
        row.id: row
        for row in await db.scalars(
            scoped(model, access).where(model.id.in_(ids), model.deleted_at.is_(None))
        )
    }
    missing = [index for index, target_id in enumerate(ids) if target_id not in rows]
    if missing:
        raise _unknown(missing, "unknown-target", "No such target.")
    off = [
        index
        for index, target_id in enumerate(ids)
        if isinstance(row := rows[target_id], Series) and row.plugin not in modalities
    ]
    if off:
        raise _unknown(off, "invalid-target", "The processor does not read this modality.")
    sites = {row.site_id for row in rows.values()}
    if len(sites) != 1:
        raise ProblemError(422, "mixed-sites", "A job's targets must lie in one site.")
    [site] = sites
    if transcribes(descriptor):
        # A transcription session (WP-92) hears the member's voice and reads nothing of the
        # project: the target only says where the member works (its site, the audit).
        return site, []

    found: list[InputRef] = []
    patients = [row for row in rows.values() if isinstance(row, Patient)]
    studies: list[Study] = [row for row in rows.values() if isinstance(row, Study)]
    series: list[Series] = [row for row in rows.values() if isinstance(row, Series)]
    found += [InputRef(InputKind.PATIENT, row.id, row.epoch) for row in patients]
    if patients:
        studies = list(
            await db.scalars(
                scoped(Study, access)
                .where(
                    Study.patient_id.in_([row.id for row in patients]),
                    Study.deleted_at.is_(None),
                )
                .order_by(Study.id)
            )
        )
    found += [InputRef(InputKind.STUDY, row.id, row.epoch) for row in studies]
    if studies:
        series = list(
            await db.scalars(
                scoped(Series, access)
                .where(
                    Series.study_id.in_([row.id for row in studies]),
                    Series.plugin.in_(modalities),
                    Series.deleted_at.is_(None),
                )
                .order_by(Series.id)
            )
        )
    found += [InputRef(InputKind.SERIES, row.id, row.epoch) for row in series]
    if series:
        assets = await db.scalars(
            scoped(Asset, access)
            .where(
                Asset.series_id.in_([row.id for row in series]),
                Asset.role == AssetRole.SOURCE,
                Asset.state == AssetState.COMPLETE,
                Asset.deleted_at.is_(None),
            )
            .order_by(Asset.id)
        )
        found += [InputRef(InputKind.ASSET, row.id, row.epoch) for row in assets]

    found += await _annotations(db, access, inputs.get("annotations", []), level, ids)
    if len(found) > MAX_INPUTS:
        raise ProblemError(
            422, "too-many-inputs", f"A job may read at most {MAX_INPUTS} objects; split it."
        )
    return site, found


async def _annotations(
    db: AsyncSession,
    access: ProjectAccess,
    required: list[dict[str, Any]],
    level: str,
    target_ids: list[uuid.UUID],
) -> list[InputRef]:
    """The annotations the descriptor requires, their revisions' derived assets, and a check
    that every target has each required kind."""
    if not required:
        return []
    within = {
        TargetKind.PATIENT: Annotation.patient_id,
        TargetKind.STUDY: Annotation.study_id,
        TargetKind.SERIES: Annotation.series_id,
    }[TargetKind(level)]
    chosen: dict[uuid.UUID, Annotation] = {}
    for index, requirement in enumerate(required):
        statuses = requirement.get("status", ["accepted"])
        rows = list(
            await db.scalars(
                scoped(Annotation, access).where(
                    within.in_(target_ids),
                    Annotation.type == requirement["type"],
                    Annotation.status.in_(statuses),
                    Annotation.deleted_at.is_(None),
                )
            )
        )
        covered = {getattr(row, f"{level}_id") for row in rows}
        lacking = [i for i, target_id in enumerate(target_ids) if target_id not in covered]
        if lacking:
            raise _unknown(
                lacking,
                "missing-annotation",
                f"The processor needs a {requirement['type']} annotation ({', '.join(statuses)}) "
                f"on each target (descriptor requirement {index}).",
            )
        chosen.update((row.id, row) for row in rows)
    if not chosen:
        return []
    keys = [(row.id, row.revision) for row in chosen.values()]
    revisions = list(
        await db.scalars(
            select(AnnotationRevision)
            .where(tuple_(AnnotationRevision.annotation_id, AnnotationRevision.revision).in_(keys))
            .order_by(AnnotationRevision.annotation_id)
        )
    )
    found = [
        InputRef(InputKind.ANNOTATION, revision.annotation_id, revision.epoch, revision.revision)
        for revision in revisions
    ]
    referenced = {asset_id for revision in revisions for asset_id in revision.assets}
    if referenced:
        assets = await db.scalars(
            scoped(Asset, access)
            .where(
                Asset.id.in_(referenced),
                Asset.state == AssetState.COMPLETE,
                Asset.deleted_at.is_(None),
            )
            .order_by(Asset.id)
        )
        found += [InputRef(InputKind.ASSET, row.id, row.epoch) for row in assets]
    return found
