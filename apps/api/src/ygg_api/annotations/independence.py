"""Independent opinions: an annotator sees the others' annotations of a task on a target
only once they have submitted their own there, when the task is `independent` (the manifest's
default). Processors' proposals and the annotator's own work always show. Admins and members who
do not annotate (viewers) see everything. Annotators never see known answers or other readers'
second readings of hidden repeat items, and on an item
where a task's AI help is withheld they see no processor's annotation of it before submitting
their own (`research`).

A task with a correction stage (`correction`) shows the readers' annotations of an item to the
annotators who are not among its readers once every reader has submitted: they are its
correctors (spec §6). When the split assigns correctors (`split.correctors`), only the item's
assigned correctors see them.

This is the server's part, a filter of what the annotation routes answer; the payloads stay
encrypted under keys every member holds, so independence is a workflow guarantee, not a
cryptographic one (architecture §19).
"""

import uuid
from typing import Any

from sqlalchemy import ColumnElement, and_, exists, not_, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ygg_api.annotations import correction, published, research, split, tasks
from ygg_api.annotations.models import FIRST_READING, Annotation, AnnotationStatus
from ygg_api.projects.authz import Permission, ProjectAccess


def independent(task: tasks.Json) -> bool:
    return bool(task.get("independent", True))


def sees_everything(access: ProjectAccess) -> bool:
    return (
        Permission.ANNOTATIONS_CONSENSUS in access.permissions
        or Permission.ANNOTATIONS_WRITE not in access.permissions
    )


def _corrector(project_id: uuid.UUID, task: tasks.Json, user_id: uuid.UUID) -> ColumnElement[bool]:
    """``user_id`` is no reader of the annotation's item of ``task`` (with assigned correctors:
    is one of its correctors) and its readings are complete."""
    mine = aliased(Annotation)
    reads: Any = exists().where(
        mine.task_id == Annotation.task_id,
        mine.target_id == Annotation.target_id,
        mine.author_user_id == user_id,
        mine.deleted_at.is_(None),
        correction.reading(mine),
    )
    condition = and_(
        Annotation.task_id == task["id"],
        ~reads,
        correction.readings_complete(project_id, task, Annotation.target_id),
    )
    if split.split_of(task) is not None:
        reader = split.ItemAssignment
        assigned = and_(
            reader.project_id == project_id,
            reader.task_id == task["id"],
            reader.target_id == Annotation.target_id,
            reader.user_id == user_id,
        )
        if split.correctors_of(task):
            # Assigned correctors: only the item's see its readings.
            condition = and_(condition, exists().where(assigned, reader.stage == split.CORRECTOR))
        else:
            condition = and_(condition, ~exists().where(assigned, reader.stage == split.READER))
    return condition


async def visible_to(
    db: AsyncSession, access: ProjectAccess, user_id: uuid.UUID
) -> ColumnElement[bool] | None:
    """The condition on `Annotation` rows the caller may see, or None when they see all.

    Besides independence: annotators never see known answers nor the others' second readings
    (`research`), and on an item where a task's AI help is withheld (`randomAssist`) they see
    no processor's annotation of the task until they have submitted their own (`research`).

    A visitor of a demo project sees only what it publishes (`published`)."""
    if access.visitor:
        return published.shown(access.project)
    if sees_everything(access):
        return None
    project = access.project
    document = await tasks.manifest(db, project.id, project.manifest_version or 0)
    every_task = list(tasks.tasks_of(document).values())
    mine = aliased(Annotation)
    answered: Any = exists().where(
        mine.task_id == Annotation.task_id,
        mine.target_id == Annotation.target_id,
        mine.author_user_id == user_id,
        mine.consensus.is_(None),
        mine.deleted_at.is_(None),
        mine.status == AnnotationStatus.SUBMITTED,
    )
    conditions: list[ColumnElement[bool]] = [
        Annotation.reference.is_(False),
        or_(Annotation.reading == FIRST_READING, Annotation.author_user_id == user_id),
    ]
    for task in every_task:
        if research.random_assist(task) is not None:
            conditions.append(
                not_(
                    and_(
                        Annotation.task_id == task["id"],
                        Annotation.author_processor.is_not(None),
                        research.withheld(project.id, task),
                        ~answered,
                    )
                )
            )
    hidden_tasks = [task for task in every_task if independent(task)]
    if hidden_tasks:
        corrects = [
            _corrector(project.id, task, user_id)
            for task in hidden_tasks
            if correction.corrected(task)
        ]
        conditions.append(
            or_(
                Annotation.task_id.not_in([task["id"] for task in hidden_tasks]),
                Annotation.author_user_id.is_(None),
                and_(Annotation.author_user_id == user_id, Annotation.consensus.is_(None)),
                answered,
                *corrects,
            )
        )
    return and_(*conditions)
