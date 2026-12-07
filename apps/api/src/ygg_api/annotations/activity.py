"""A project's progress and activity for its statistics page (spec §6, since 1.68.0), computed
here from plaintext metadata only: annotations' task, target, author, status and times, and
annotation sessions' times. Nothing is decrypted, so it is the same with or without end-to-end
encryption, and it is one set of aggregate queries whatever the project's size.

What the content of annotations says (labels, agreement between readers, processors against
readers) is the statistics report's, a job of the export worker (`statistics-report`,
``specs/export/native-v1.md`` §11.9), which decrypts what the project grants it.

**Who sees whose rows.** Admins (`audit.read`, who see every reader's annotations and sessions)
get every reader: members, processors and imported datasets. Anyone else gets their own row and
their own days only, so a reader learns nothing of the others' pace while independent reading
is going on; the task figures (`progress`) are everyone's, as on the overview.

A reader's figures count live annotations of the current manifest's tasks that are a reading:
consensus results, known answers and second readings of repeat items are none, and an imported
dataset's annotations superseded later do not count. A processor's outputs and a dataset's
annotations are listed as theirs but complete no item (`progress`).
"""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter
from sqlalchemy import Date, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.annotations import independence, tasks
from ygg_api.annotations.models import (
    FIRST_READING,
    Annotation,
    AnnotationSession,
    AnnotationStatus,
)
from ygg_api.annotations.progress import TaskProgress, progress, queue_left
from ygg_api.annotations.service import Scope, in_scope
from ygg_api.auth.sessions import CurrentAuth
from ygg_api.db import Session
from ygg_api.projects.authz import Permission, ProjectAccess, allowed
from ygg_api.schema import ApiModel

DAYS = 30
"""How many days `days` covers, today included."""


class ReaderTask(ApiModel):
    task: str
    draft: int = 0
    submitted: int = 0
    proposal: int = 0
    last_active: datetime | None = None
    """The latest save of the reader's annotations of the task."""


class ReaderActivity(ApiModel):
    kind: Literal["user", "processor", "dataset"]
    id: str
    """A user's ID, a processor's manifest entry, or an imported dataset's name."""
    tasks: list[ReaderTask]
    draft: int = 0
    submitted: int = 0
    proposal: int = 0
    last_active: datetime | None = None
    active_seconds: int = 0
    """Members only: the active time their annotation sessions counted."""
    sessions: int = 0
    items: int = 0
    """Members only: the items their sessions touched."""


class DayCount(ApiModel):
    day: date
    submitted: int
    """Members' submitted annotations last saved that day (UTC)."""


class AnnotationActivity(ApiModel):
    manifest_version: int | None
    tasks: list[TaskProgress]
    readers: list[ReaderActivity]
    """Every reader for admins, else the caller's own row only (`ownOnly`)."""
    days: list[DayCount]
    """The last 30 days, oldest first, every day listed."""
    queue_left: int | None
    """For an annotator: the items their queue still offers (at most 10,000)."""
    own_only: bool


async def activity(
    db: AsyncSession, access: ProjectAccess, user_id: uuid.UUID, now: datetime | None = None
) -> AnnotationActivity:
    project = access.project
    site = access.site_scope
    scope = Scope(project, site)
    everyone = independence.sees_everything(access)
    document = await tasks.manifest(db, project.id, project.manifest_version or 0)
    task_ids = list(tasks.tasks_of(document))
    progressed = await progress(db, project, site, user_id)

    readings = in_scope(
        select(
            Annotation.author_user_id,
            Annotation.author_processor,
            Annotation.dataset,
            Annotation.task_id,
            Annotation.status,
            func.count(),
            func.max(Annotation.updated_at),
        ),
        Annotation,
        scope,
    ).where(
        Annotation.task_id.in_(task_ids),
        Annotation.consensus.is_(None),
        Annotation.reference.is_(False),
        Annotation.reading == FIRST_READING,
        Annotation.superseded_at.is_(None),
    )
    if not everyone:
        readings = readings.where(Annotation.author_user_id == user_id)
    rows: dict[tuple[str, str], ReaderActivity] = {}
    for user, processor, dataset, task_id, status, count, latest in await db.execute(
        readings.group_by(
            Annotation.author_user_id,
            Annotation.author_processor,
            Annotation.dataset,
            Annotation.task_id,
            Annotation.status,
        )
    ):
        kind: Literal["user", "processor", "dataset"]
        if dataset is not None:
            kind, key = "dataset", str(dataset)
        elif user is not None:
            kind, key = "user", str(user)
        else:
            kind, key = "processor", str(processor)
        reader = rows.setdefault((kind, key), ReaderActivity(kind=kind, id=key, tasks=[]))
        entry = next((t for t in reader.tasks if t.task == task_id), None)
        if entry is None:
            entry = ReaderTask(task=task_id)
            reader.tasks.append(entry)
        if status in (
            AnnotationStatus.DRAFT,
            AnnotationStatus.SUBMITTED,
            AnnotationStatus.PROPOSAL,
        ):
            field = status.value
            setattr(entry, field, getattr(entry, field) + count)
            setattr(reader, field, getattr(reader, field) + count)
        for holder in (entry, reader):
            if holder.last_active is None or latest > holder.last_active:
                holder.last_active = latest

    sessions = (
        select(
            AnnotationSession.user_id,
            func.count(),
            func.coalesce(func.sum(AnnotationSession.active_seconds), 0),
            func.coalesce(func.sum(AnnotationSession.items), 0),
            func.max(AnnotationSession.last_seen_at),
        )
        .where(
            AnnotationSession.project_id == project.id,
            AnnotationSession.discarded_at.is_(None),
        )
        .group_by(AnnotationSession.user_id)
    )
    if not everyone:
        sessions = sessions.where(AnnotationSession.user_id == user_id)
    for user, count, seconds, items, seen in await db.execute(sessions):
        reader = rows.setdefault(
            ("user", str(user)), ReaderActivity(kind="user", id=str(user), tasks=[])
        )
        reader.sessions = int(count)
        reader.active_seconds = int(seconds)
        reader.items = int(items)
        if reader.last_active is None or seen > reader.last_active:
            reader.last_active = seen

    today = (now or datetime.now(UTC)).date()
    first = today - timedelta(days=DAYS - 1)
    day = cast(func.timezone("UTC", Annotation.updated_at), Date)
    daily = in_scope(select(day, func.count()), Annotation, scope).where(
        Annotation.task_id.in_(task_ids),
        Annotation.author_user_id.is_not(None),
        Annotation.dataset.is_(None),
        Annotation.status == AnnotationStatus.SUBMITTED,
        Annotation.consensus.is_(None),
        Annotation.reference.is_(False),
        Annotation.reading == FIRST_READING,
        Annotation.updated_at >= datetime(first.year, first.month, first.day, tzinfo=UTC),
    )
    if not everyone:
        daily = daily.where(Annotation.author_user_id == user_id)
    counted = {d: int(n) for d, n in await db.execute(daily.group_by(day))}
    days = [
        DayCount(day=first + timedelta(days=n), submitted=counted.get(first + timedelta(days=n), 0))
        for n in range(DAYS)
    ]

    left = None
    if Permission.ANNOTATIONS_WRITE in access.permissions:
        left = await queue_left(db, project, site, user_id, document)

    order = {task_id: n for n, task_id in enumerate(task_ids)}
    for reader in rows.values():
        reader.tasks.sort(key=lambda t: order.get(t.task, len(order)))
    readers = sorted(
        rows.values(),
        key=lambda r: (
            ("user", "processor", "dataset").index(r.kind),
            -r.submitted,
            -r.draft,
            r.id,
        ),
    )
    return AnnotationActivity(
        manifest_version=progressed.manifest_version,
        tasks=progressed.tasks,
        readers=readers,
        days=days,
        queue_left=left,
        own_only=not everyone,
    )


router = APIRouter(prefix="/projects/{project_id}/annotations", tags=["annotations"])


@router.get("/activity")
async def get_annotation_activity(
    access: Annotated[ProjectAccess, allowed(Permission.DATA_READ)],
    auth: CurrentAuth,
    db: Session,
) -> AnnotationActivity:
    """Progress and activity within the caller's site scope: every task's figures, each
    reader's annotations by task and status with their sessions' time (every reader for
    admins, else the caller's own), and the members' submissions of the last 30 days."""
    return await activity(db, access, auth.user.id)
