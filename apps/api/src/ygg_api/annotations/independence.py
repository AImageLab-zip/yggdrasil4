"""Independent opinions (WP-81): an annotator sees the others' annotations of a task on a target
only once they have submitted their own there, when the task is `independent` (the manifest's
default). Processors' proposals and the annotator's own work always show. Reviewers, admins and
members who do not annotate (viewers) see everything.

This is the server's part, a filter of what the annotation routes answer; the payloads stay
encrypted under keys every member holds, so independence is a workflow guarantee, not a
cryptographic one (architecture §19).
"""

import uuid
from typing import Any

from sqlalchemy import ColumnElement, and_, exists, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ygg_api.annotations import tasks
from ygg_api.annotations.models import Annotation, AnnotationStatus
from ygg_api.projects.authz import Permission, ProjectAccess

DONE = (AnnotationStatus.SUBMITTED, AnnotationStatus.ACCEPTED)


def independent(task: tasks.Json) -> bool:
    return bool(task.get("independent", True))


def sees_everything(access: ProjectAccess) -> bool:
    return (
        Permission.ANNOTATIONS_REVIEW in access.permissions
        or Permission.ANNOTATIONS_WRITE not in access.permissions
    )


async def visible_to(
    db: AsyncSession, access: ProjectAccess, user_id: uuid.UUID
) -> ColumnElement[bool] | None:
    """The condition on `Annotation` rows the caller may see, or None when they see all."""
    if sees_everything(access):
        return None
    project = access.project
    document = await tasks.manifest(db, project.id, project.manifest_version or 0)
    hidden = [task["id"] for task in tasks.tasks_of(document).values() if independent(task)]
    if not hidden:
        return None
    mine = aliased(Annotation)
    answered: Any = exists().where(
        mine.task_id == Annotation.task_id,
        mine.target_id == Annotation.target_id,
        mine.author_user_id == user_id,
        mine.consensus.is_(None),
        mine.deleted_at.is_(None),
        mine.status.in_(DONE),
    )
    return or_(
        Annotation.task_id.not_in(hidden),
        Annotation.author_user_id.is_(None),
        and_(Annotation.author_user_id == user_id, Annotation.consensus.is_(None)),
        answered,
    )
