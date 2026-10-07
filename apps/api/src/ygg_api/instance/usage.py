"""Usage metadata of every project for the superadmin console (spec §13).

The projects table (`GET /v1/admin/projects`) and a project's detail (`GET …/{id}`) are built
from plaintext columns only: sizes, counts, statuses and times. Superadmins see them for every
project without being members; the routes never return encrypted fields.
"""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query
from pydantic import Field
from sqlalchemy import Date, ScalarSelect, and_, cast, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.annotations.models import Annotation
from ygg_api.annotations.progress import Progress, progress
from ygg_api.audit import AuditAction, AuditEvent
from ygg_api.auth.models import Session as SessionRow
from ygg_api.auth.models import User
from ygg_api.auth.sessions import Superadmin
from ygg_api.data.models import Asset, AssetRole, Patient, Series, Study
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.exports import quota as export_quota
from ygg_api.processors.models import (
    Deployment,
    Job,
    JobStatus,
    Processor,
    ProcessorAccess,
    ProcessorKind,
    ProcessorStatus,
)
from ygg_api.projects.authz import Role
from ygg_api.projects.models import KeyWrap, Membership, MembershipState, Project, ProjectStatus
from ygg_api.projects.routes import MemberFlags, Quotas
from ygg_api.schema import ApiModel

router = APIRouter(prefix="/admin/projects", tags=["admin"])

FAILED_JOBS = (JobStatus.FAILED, JobStatus.EXPIRED)
PENDING_MEMBERS = (MembershipState.INVITED, MembershipState.AWAITING_KEY)
FAILED_JOBS_WINDOW = timedelta(days=7)
RECENT_JOBS = 50
ACTIVE_WINDOWS = (7, 30)
"""Days over which a project's active users are counted."""


def _now() -> datetime:
    return datetime.now(UTC)


# --- Projects table ---------------------------------------------------------------------------


class ProjectUsage(ApiModel):
    storage_bytes: int
    """Ciphertext bytes of the live assets, pending ones included: what the storage quota
    counts."""
    patients: int
    studies: int
    series: int
    annotations: int
    """Live annotations, of every status."""
    members: int
    """Active memberships."""
    pending_members: int
    """Invited, or waiting for a key."""
    processors: int
    """Active processors."""
    export_bytes: int
    """Bytes of live export archives on the host (complete parts and reserved chunks): what
    the export quota counts."""
    jobs_failed_7d: Annotated[int, Field(alias="jobsFailed7d")]
    """Jobs that failed or expired in the last 7 days."""
    last_activity_at: datetime | None
    """The time of the project's latest audit event."""


class RecoveryState(ApiModel):
    mode: Literal["re-share"]
    """How members who lose their keys get access back (spec §8): at launch every project is
    "re-share only" (an admin re-wraps the project key to the member's new identity)."""
    admins_with_key: int
    """Active admins holding a wrap of the current epoch. At 0, nobody can re-share and the
    data cannot be recovered."""


class AdminProject(ApiModel):
    """A project as the superadmin console shows it: plaintext fields and usage only."""

    id: uuid.UUID
    slug: str
    title: str
    summary: str
    status: ProjectStatus
    resume_status: ProjectStatus | None
    """While suspended, the status that resuming restores."""
    quotas: Quotas
    manifest_version: int | None
    epoch: int
    creator_id: uuid.UUID
    created_at: datetime
    updated_at: datetime
    usage: ProjectUsage
    recovery: RecoveryState


def _count(model: Any, *where: Any) -> ScalarSelect[int]:
    return (
        select(func.count())
        .select_from(model)
        .where(model.project_id == Project.id, *where)
        .correlate(Project)
        .scalar_subquery()
    )


def _usage_columns(now: datetime) -> list[Any]:
    """Correlated subqueries over `Project`, in the order `_project_out` reads them."""
    return [
        select(func.coalesce(func.sum(Asset.size), 0))
        .where(Asset.project_id == Project.id, Asset.deleted_at.is_(None))
        .correlate(Project)
        .scalar_subquery(),
        _count(Patient, Patient.deleted_at.is_(None)),
        _count(Study, Study.deleted_at.is_(None)),
        _count(Series, Series.deleted_at.is_(None)),
        _count(Annotation, Annotation.deleted_at.is_(None)),
        _count(Membership, Membership.state == MembershipState.ACTIVE),
        _count(Membership, Membership.state.in_(PENDING_MEMBERS)),
        _count(
            Processor,
            Processor.status == ProcessorStatus.ACTIVE,
            Processor.kind == ProcessorKind.PROCESSOR,
        ),
        _count(Job, Job.status.in_(FAILED_JOBS), Job.updated_at >= now - FAILED_JOBS_WINDOW),
        select(AuditEvent.occurred_at)
        .where(AuditEvent.project_id == Project.id)
        .order_by(AuditEvent.seq.desc())
        .limit(1)
        .correlate(Project)
        .scalar_subquery(),
        select(func.count())
        .select_from(Membership)
        .join(
            KeyWrap,
            and_(
                KeyWrap.project_id == Membership.project_id,
                KeyWrap.recipient_id == Membership.user_id,
                KeyWrap.epoch == Project.epoch,
            ),
        )
        .where(
            Membership.project_id == Project.id,
            Membership.role == Role.ADMIN,
            Membership.state == MembershipState.ACTIVE,
        )
        .correlate(Project)
        .scalar_subquery(),
        export_quota.used_bytes(Project.id),
    ]


def _project_out(project: Project, values: tuple[Any, ...]) -> AdminProject:
    (
        storage,
        patients,
        studies,
        series,
        annotations,
        members,
        pending,
        processors,
        failed,
        last_activity,
        admins_with_key,
        export_bytes,
    ) = values
    return AdminProject(
        id=project.id,
        slug=project.slug,
        title=project.title,
        summary=project.summary,
        status=project.status,
        resume_status=project.resume_status,
        quotas=Quotas.of(project),
        manifest_version=project.manifest_version,
        epoch=project.epoch,
        creator_id=project.creator_id,
        created_at=project.created_at,
        updated_at=project.updated_at,
        usage=ProjectUsage(
            storage_bytes=int(storage),
            patients=patients,
            studies=studies,
            series=series,
            annotations=annotations,
            members=members,
            pending_members=pending,
            processors=processors,
            export_bytes=int(export_bytes),
            jobs_failed_7d=failed,
            last_activity_at=last_activity,
        ),
        recovery=RecoveryState(mode="re-share", admins_with_key=admins_with_key),
    )


async def admin_projects(db: AsyncSession, *where: Any, limit: int = 1) -> list[AdminProject]:
    rows = await db.execute(
        select(Project, *_usage_columns(_now())).where(*where).order_by(Project.id).limit(limit)
    )
    return [_project_out(row[0], tuple(row[1:])) for row in rows]


async def admin_project(db: AsyncSession, project_id: uuid.UUID) -> AdminProject:
    found = await admin_projects(db, Project.id == project_id)
    if not found:
        raise ProblemError(404, "not-found", "No such project.")
    return found[0]


@router.get("")
async def list_admin_projects(
    _: Superadmin,
    db: Session,
    status: Annotated[list[ProjectStatus] | None, Query(description="Only these statuses.")] = None,
    after: Annotated[uuid.UUID | None, Query(description="Return projects after this ID.")] = None,
    limit: Annotated[int, Query(ge=1, le=1000)] = 1000,
) -> list[AdminProject]:
    """Every project with its usage, by ID. The console sorts and filters the rows itself."""
    where: list[Any] = []
    if status:
        where.append(Project.status.in_(status))
    if after is not None:
        where.append(Project.id > after)
    return await admin_projects(db, *where, limit=limit)


# --- Project detail ---------------------------------------------------------------------------


class StorageShare(ApiModel):
    """Live assets of one modality entry and role."""

    modality: str
    """The manifest's modality entry ID."""
    plugin: str
    role: AssetRole
    assets: int
    bytes: int


class ActivityDay(ApiModel):
    """What happened in the project on one day (UTC), from its audit chain."""

    date: date
    uploads: int
    """Assets uploaded (`asset.upload`), derived ones included."""
    annotations: int
    """Annotations created (`annotation.create`)."""


class ActiveUsers(ApiModel):
    days: int
    seen: int
    """Active members who signed in or refreshed a session in the window."""
    contributed: int
    """Active members who changed something in the project in the window (an event of its
    audit chain names them)."""


class AdminMember(ApiModel):
    user_id: uuid.UUID
    email: str
    role: str
    state: MembershipState
    flags: MemberFlags
    site_id: uuid.UUID | None
    joined_at: datetime
    last_sign_in_at: datetime | None
    last_seen_at: datetime | None
    """The latest refresh of any of the account's sessions."""


class JobCounts(ApiModel):
    queued: int = 0
    claimed: int = 0
    running: int = 0
    uploading: int = 0
    succeeded: int = 0
    failed: int = 0
    expired: int = 0
    cancelled: int = 0


class AdminProcessor(ApiModel):
    id: uuid.UUID
    entry_id: str
    name: str | None
    """The descriptor's `name`."""
    version: str | None
    """The descriptor's `version`."""
    access: ProcessorAccess
    kind: ProcessorKind
    """A processor, or an export worker (which packages exports and runs no jobs)."""
    deployment: Deployment
    status: ProcessorStatus
    created_at: datetime
    revoked_at: datetime | None
    jobs: JobCounts
    """Every job of the processor, by status."""
    last_job_at: datetime | None


class AdminJob(ApiModel):
    id: uuid.UUID
    processor_id: uuid.UUID
    status: JobStatus
    site_id: uuid.UUID
    created_at: datetime
    updated_at: datetime
    expiries: int


class AdminProjectDetail(AdminProject):
    storage_by_modality: list[StorageShare]
    activity: list[ActivityDay]
    """Days with uploads or new annotations, oldest first; days without are left out."""
    active_users: list[ActiveUsers]
    """Over the last 7 and 30 days."""
    tasks: Progress
    """Completion per task of the current manifest, over every site."""
    members: list[AdminMember]
    """Members that were not removed, by joining time."""
    processors: list[AdminProcessor]
    recent_jobs: list[AdminJob]
    """The project's latest jobs, newest first."""


async def _storage(db: AsyncSession, project_id: uuid.UUID) -> list[StorageShare]:
    rows = await db.execute(
        select(Series.modality, Series.plugin, Asset.role, func.count(), func.sum(Asset.size))
        .join(Series, Series.id == Asset.series_id)
        .where(Asset.project_id == project_id, Asset.deleted_at.is_(None))
        .group_by(Series.modality, Series.plugin, Asset.role)
        .order_by(Series.modality, Series.plugin, Asset.role)
    )
    return [
        StorageShare(modality=modality, plugin=plugin, role=role, assets=count, bytes=int(total))
        for modality, plugin, role, count, total in rows
    ]


async def _activity(db: AsyncSession, project_id: uuid.UUID, days: int) -> list[ActivityDay]:
    day = cast(func.timezone("UTC", AuditEvent.occurred_at), Date)
    start = datetime.combine(_now().date() - timedelta(days=days - 1), datetime.min.time(), UTC)
    rows = await db.execute(
        select(
            day,
            func.count().filter(AuditEvent.action == AuditAction.ASSET_UPLOAD),
            func.count().filter(AuditEvent.action == AuditAction.ANNOTATION_CREATE),
        )
        .where(
            AuditEvent.project_id == project_id,
            AuditEvent.occurred_at >= start,
            AuditEvent.action.in_((AuditAction.ASSET_UPLOAD, AuditAction.ANNOTATION_CREATE)),
        )
        .group_by(day)
        .order_by(day)
    )
    return [
        ActivityDay(date=moment, uploads=uploads, annotations=annotations)
        for moment, uploads, annotations in rows
    ]


async def _active_users(db: AsyncSession, project_id: uuid.UUID, days: int) -> ActiveUsers:
    cutoff = _now() - timedelta(days=days)
    member = and_(Membership.project_id == project_id, Membership.state == MembershipState.ACTIVE)
    seen = await db.scalar(
        select(func.count())
        .select_from(Membership)
        .join(User, User.id == Membership.user_id)
        .where(
            member,
            or_(
                User.last_sign_in_at >= cutoff,
                exists().where(SessionRow.user_id == User.id, SessionRow.last_seen_at >= cutoff),
            ),
        )
    )
    contributed = await db.scalar(
        select(func.count(func.distinct(AuditEvent.actor_id)))
        .join(Membership, Membership.user_id == AuditEvent.actor_id)
        .where(member, AuditEvent.project_id == project_id, AuditEvent.occurred_at >= cutoff)
    )
    return ActiveUsers(days=days, seen=seen or 0, contributed=contributed or 0)


async def _members(db: AsyncSession, project_id: uuid.UUID) -> list[AdminMember]:
    last_seen = (
        select(func.max(SessionRow.last_seen_at))
        .where(SessionRow.user_id == User.id)
        .correlate(User)
        .scalar_subquery()
    )
    rows = await db.execute(
        select(Membership, User.email, User.last_sign_in_at, last_seen)
        .join(User, User.id == Membership.user_id)
        .where(Membership.project_id == project_id, Membership.state != MembershipState.REMOVED)
        .order_by(Membership.created_at, Membership.user_id)
    )
    return [
        AdminMember(
            user_id=membership.user_id,
            email=email,
            role=membership.role,
            state=membership.state,
            flags=MemberFlags(
                can_upload=membership.can_upload,
                reviewer=membership.reviewer,
                can_run_processors=membership.can_run_processors,
            ),
            site_id=membership.site_id,
            joined_at=membership.created_at,
            last_sign_in_at=signed_in,
            last_seen_at=seen,
        )
        for membership, email, signed_in, seen in rows
    ]


def _text(value: object) -> str | None:
    return value if isinstance(value, str) else None


async def _processors(db: AsyncSession, project_id: uuid.UUID) -> list[AdminProcessor]:
    counts: dict[uuid.UUID, dict[str, int]] = {}
    last: dict[uuid.UUID, datetime] = {}
    for processor_id, status, count, newest in await db.execute(
        select(Job.processor_id, Job.status, func.count(), func.max(Job.created_at))
        .where(Job.project_id == project_id)
        .group_by(Job.processor_id, Job.status)
    ):
        counts.setdefault(processor_id, {})[status.value] = count
        last[processor_id] = max(newest, last.get(processor_id, newest))
    processors = await db.scalars(
        select(Processor).where(Processor.project_id == project_id).order_by(Processor.created_at)
    )
    return [
        AdminProcessor(
            id=processor.id,
            entry_id=processor.entry_id,
            name=_text(processor.descriptor.get("name")),
            version=_text(processor.descriptor.get("version")),
            access=processor.access,
            kind=processor.kind,
            deployment=processor.deployment,
            status=processor.status,
            created_at=processor.created_at,
            revoked_at=processor.revoked_at,
            jobs=JobCounts(**counts.get(processor.id, {})),
            last_job_at=last.get(processor.id),
        )
        for processor in processors
    ]


async def _recent_jobs(db: AsyncSession, project_id: uuid.UUID) -> list[AdminJob]:
    jobs = await db.scalars(
        select(Job).where(Job.project_id == project_id).order_by(Job.id.desc()).limit(RECENT_JOBS)
    )
    return [
        AdminJob(
            id=job.id,
            processor_id=job.processor_id,
            status=job.status,
            site_id=job.site_id,
            created_at=job.created_at,
            updated_at=job.updated_at,
            expiries=job.expiries,
        )
        for job in jobs
    ]


@router.get("/{project_id}")
async def get_admin_project(
    project_id: uuid.UUID,
    _: Superadmin,
    db: Session,
    days: Annotated[
        int, Query(ge=1, le=366, description="Days of activity to return, today included.")
    ] = 90,
) -> AdminProjectDetail:
    """A project's usage in detail: storage by modality, activity over time, active users,
    task completion, members with their last sign-in, and processors with their jobs."""
    project = await db.get(Project, project_id)
    if project is None:
        raise ProblemError(404, "not-found", "No such project.")
    summary = await admin_project(db, project_id)
    return AdminProjectDetail(
        **dict(summary),
        storage_by_modality=await _storage(db, project_id),
        activity=await _activity(db, project_id, days),
        active_users=[await _active_users(db, project_id, window) for window in ACTIVE_WINDOWS],
        tasks=await progress(db, project, None, None),
        members=await _members(db, project_id),
        processors=await _processors(db, project_id),
        recent_jobs=await _recent_jobs(db, project_id),
    )
