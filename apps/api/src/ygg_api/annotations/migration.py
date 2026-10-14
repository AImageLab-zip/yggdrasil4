"""Annotation migration on manifest edits (WP-95, spec §6, §11; specs/README.md manifest rule 6).

A manifest version may remove or redefine a task, option, level, label or clinical form field
that annotations or patients' answers use, when the same publication migrates or archives every
use. The bodies are encrypted, so the admin's client decides which annotations and answers are
affected, reads them and sends the result with the manifest (`PublishManifest.migration`); the
server applies it in the publishing transaction, so either the version and its migration land
together or neither does:

- **archive** (before the orphan check): each named annotation, and the region-level annotations
  on it, becomes archived: a tombstone that stays (`archived_at`, `archived_version`), listed with
  `archived=true`, exportable, never purged while its patient lives. Processors' outputs that
  use a removed ID are archived, never migrated: only their processor signs them.
- **revisions** (after the version is stored): a member's annotation gets a revision whose body
  the client rewrote (IDs mapped), sealed for the new task ref `task@version`. It keeps the
  annotation's status, review, method and `derivedFrom`; its actor stays the author and
  `migrated_by` names the admin. Accepted annotations are migrated too: the change is the
  manifest's, not a new answer.
- **patients**: a patient's metadata rewritten with mapped or archived (`archivedForm`) answers,
  at the next metadata revision.

Every archived, migrated and rewritten object is audited in the same transaction.
"""

import hashlib
import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Annotated, Self

from pydantic import Field, model_validator
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit
from ygg_api.annotations import service, tasks
from ygg_api.annotations.models import Annotation, AnnotationRevision, TargetKind
from ygg_api.annotations.service import Author, Content, Payload, References, Scope, Target
from ygg_api.data.models import KeyMode, Patient
from ygg_api.data.rows import EncMeta
from ygg_api.errors import InvalidParam, ProblemError
from ygg_api.projects.epochs import check_current
from ygg_api.projects.models import Project
from ygg_api.schema import ApiModel

MAX_MIGRATED = 10_000
"""Objects of each kind one publication migrates. The request size limit (16 MiB by default)
usually binds first: larger migrations are a follow-up (architecture §32)."""


class MigratedRevision(ApiModel):
    id: uuid.UUID
    """The annotation."""
    revision: Annotated[int, Field(ge=2, le=2**31 - 1)]
    """The new revision's number: the current one plus one."""
    payload: Payload
    """Sealed by the admin's client for the annotation, this revision and the task ref
    `task@<the new manifest version>`."""
    assets: References = Field(default_factory=list)
    """Derived assets the new body references (a labelmap's mask, unchanged)."""


class MigratedPatient(ApiModel):
    id: uuid.UUID
    enc_meta: EncMeta
    """The patient's metadata with its answers mapped or archived, at the next revision."""


TaskId = Annotated[str, Field(min_length=1, max_length=64)]


class Surveyed(ApiModel):
    """What the publishing client surveyed before it chose the migration (WP-107; threat-model
    limit 12): the tasks whose annotations it read for what the version removes or changes, and
    the SHA-256 of `"<annotation ID>:<revision>\\n"` for each of their live annotations, in ID
    order. The server recomputes it under the project lock and refuses the version when an
    annotation was written, revised or deleted since (`survey-stale`), so nothing written after
    the survey is orphaned silently."""

    tasks: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=64)]], Field(max_length=1000)
    ]
    digest: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class Migration(ApiModel):
    """What a manifest version's publication migrates (WP-95)."""

    surveyed: Surveyed | None = None
    """The survey the client based it on (WP-107), checked before anything is migrated."""

    archive: Annotated[list[uuid.UUID], Field(max_length=MAX_MIGRATED)] = Field(
        default_factory=list
    )
    """Annotations to archive, with the region-level annotations on them."""
    revisions: Annotated[list[MigratedRevision], Field(max_length=MAX_MIGRATED)] = Field(
        default_factory=list
    )
    """Members' annotations to migrate."""
    patients: Annotated[list[MigratedPatient], Field(max_length=MAX_MIGRATED)] = Field(
        default_factory=list
    )
    """Patients whose clinical form answers are mapped or archived."""

    @model_validator(mode="after")
    def _each_once(self) -> Self:
        annotations = [*self.archive, *(item.id for item in self.revisions)]
        if len(set(annotations)) != len(annotations):
            raise ValueError("Each annotation is archived or migrated once")
        patients = [item.id for item in self.patients]
        if len(set(patients)) != len(patients):
            raise ValueError("Each patient appears once")
        return self


def _bad(pointer: str, slug: str, detail: str, status: int = 422) -> ProblemError:
    return ProblemError(
        status, slug, detail, errors=[InvalidParam(pointer=pointer, detail=detail, code=slug)]
    )


async def _live(
    db: AsyncSession, project: Project, ids: list[uuid.UUID], pointer: str
) -> dict[uuid.UUID, Annotation]:
    """The live annotations ``ids`` names in the project (422 `unknown-annotation` otherwise),
    locked for the publication."""
    found = {
        row.id: row
        for row in await db.scalars(
            select(Annotation)
            .where(
                Annotation.project_id == project.id,
                Annotation.id.in_(ids),
                Annotation.deleted_at.is_(None),
            )
            .with_for_update()
        )
    }
    for index, annotation_id in enumerate(ids):
        if annotation_id not in found:
            raise _bad(f"{pointer}/{index}", "unknown-annotation", "No such live annotation here.")
    return found


async def archive(
    db: AsyncSession,
    project: Project,
    migration: Migration,
    *,
    version: int,
    at: datetime,
    actor: uuid.UUID,
) -> int:
    """Archive the annotations ``migration.archive`` names, and the region-level annotations
    on them, as of manifest ``version``. Returns how many were archived."""
    if not migration.archive:
        return 0
    await _live(db, project, migration.archive, "/body/migration/archive")
    values = {
        "deleted_at": at,
        "updated_at": at,
        "archived_at": at,
        "archived_version": version,
    }
    regions = (
        await db.execute(
            update(Annotation)
            .where(
                Annotation.project_id == project.id,
                Annotation.deleted_at.is_(None),
                Annotation.target_kind == TargetKind.ANNOTATION,
                Annotation.target_id.in_(migration.archive),
            )
            .values(**values)
            .returning(Annotation.id, Annotation.site_id)
        )
    ).all()
    named = (
        await db.execute(
            update(Annotation)
            .where(Annotation.project_id == project.id, Annotation.id.in_(migration.archive))
            .values(**values)
            .returning(Annotation.id, Annotation.site_id)
        )
    ).all()
    for annotation_id, site_id in [*named, *regions]:
        await audit.append(
            db,
            audit.AuditAction.ANNOTATION_ARCHIVE,
            actor_id=actor,
            object_id=annotation_id,
            project_id=project.id,
            site_id=site_id,
        )
    return len(named) + len(regions)


async def migrate(
    db: AsyncSession,
    project: Project,
    migration: Migration,
    *,
    version: int,
    document: tasks.Json,
    actor: uuid.UUID,
) -> None:
    """Append the migrated revisions and rewrite the patients' metadata. The new manifest
    ``version`` (``document``) is stored by now: the revisions name it."""
    pointer = "/body/migration/revisions"
    rows = await _live(db, project, [item.id for item in migration.revisions], pointer)
    scope = Scope(project, None)
    for index, item in enumerate(migration.revisions):
        at = f"{pointer}/{index}"
        row = rows[item.id]
        if row.author_user_id is None:
            raise _bad(
                at,
                "migration-processor",
                "A processor's output is archived, not migrated: only its processor signs it.",
            )
        if item.revision != row.revision + 1:
            raise _bad(
                f"{at}/revision",
                "revision-conflict",
                f"The annotation is at revision {row.revision}.",
                status=409,
            )
        if item.payload.key_mode is not KeyMode.DERIVED:
            raise _bad(
                f"{at}/payload/keyMode",
                "invalid-key-mode",
                "Members derive payload keys from the epoch secret.",
            )
        check_current(project, item.payload.epoch)
        target = Target(kind=row.target_kind, id=row.target_id)
        placement = await service.locate(db, scope, target)
        # The orphan check kept the identity of every task live annotations use; the new
        # version must still define it with this type. (Not `service.check_task`: its cache
        # would remember a version this transaction may yet roll back.)
        task = tasks.tasks_of(document).get(row.task_id)
        if task is None or task.get("type") != row.type:
            raise _bad(at, "unknown-task", f"Version {version} does not define {row.task_id!r}.")
        await service.check_assets(db, scope, placement, item.assets)
        previous = await db.get_one(AnnotationRevision, (row.id, row.revision))
        await service.check_member_signature(
            db,
            project,
            writer=actor,
            author=row.author_user_id,
            annotation_id=row.id,
            revision=item.revision,
            target=target,
            task_ref=f"{row.task_id}@{version}",
            consensus=row.consensus,
            derived_from=previous.derived_from,
            payload=item.payload,
            pointer=f"{at}/payload",
        )
        content = Content(
            task_version=version,
            status=row.status,
            method=previous.method,
            payload=item.payload,
            assets=item.assets,
            derived_from=list(previous.derived_from),
        )
        revision = service.revision_row(
            row, item.revision, content, Author(user_id=row.author_user_id)
        )
        revision.migrated_by = actor
        db.add(revision)
        row.revision = item.revision
        await audit.append(
            db,
            audit.AuditAction.ANNOTATION_MIGRATE,
            actor_id=actor,
            object_id=row.id,
            project_id=project.id,
            site_id=row.site_id,
        )

    patients = {
        row.id: row
        for row in await db.scalars(
            select(Patient).where(
                Patient.project_id == project.id,
                Patient.id.in_([item.id for item in migration.patients]),
                Patient.deleted_at.is_(None),
            )
        )
    }
    for index, patient in enumerate(migration.patients):
        at = f"/body/migration/patients/{index}"
        found = patients.get(patient.id)
        if found is None:
            raise _bad(at, "unknown-patient", "No such live patient here.")
        patient.enc_meta.store(found, project, pointer=f"{at}/encMeta")
        await audit.append(
            db,
            audit.AuditAction.PATIENT_MIGRATE,
            actor_id=actor,
            object_id=found.id,
            project_id=project.id,
            site_id=found.site_id,
        )


def surveyed_digest(rows: Sequence[tuple[uuid.UUID, int]]) -> str:
    """`Surveyed.digest` over live annotations' `(id, revision)` (any order)."""
    lines = "".join(f"{row_id}:{revision}\n" for row_id, revision in sorted(rows))
    return hashlib.sha256(lines.encode()).hexdigest()


async def check_survey(db: AsyncSession, project: Project, surveyed: Surveyed) -> None:
    """Refuses a publication whose survey is out of date (`Surveyed`); the caller holds the
    project lock, which every annotation write takes too."""
    rows = (
        await db.execute(
            select(Annotation.id, Annotation.revision).where(
                Annotation.project_id == project.id,
                Annotation.task_id.in_(surveyed.tasks),
                Annotation.deleted_at.is_(None),
            )
        )
    ).all()
    if surveyed_digest([(row_id, revision) for row_id, revision in rows]) != surveyed.digest:
        raise ProblemError(
            409,
            "survey-stale",
            "Annotations of the tasks this version changes were written or revised since they "
            "were checked: check them again before publishing.",
        )
