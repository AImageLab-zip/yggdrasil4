"""Project, site and project-audit routes.

On-prem, a superadmin creates a project shell for its first admin (the request flow is
``ygg_api.instance.requests``).
That admin is the project's creator, the signer of its genesis record and of its first key epoch.
Memberships and keys are in ``members`` and ``epochs``.
"""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal, Self

from fastapi import APIRouter, Query, Response
from pydantic import Field, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit, jobs
from ygg_api.auth.models import AccountTier, User
from ygg_api.auth.sessions import CurrentAuth, Superadmin
from ygg_api.auth.users import Email, get_or_create_user
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.projects import epochs
from ygg_api.projects.authz import (
    VISITOR,
    VISITOR_STATUSES,
    Flag,
    Permission,
    ProjectAccess,
    Role,
    allowed,
    flags_of,
    permissions_of,
    visitor_membership,
)
from ygg_api.projects.models import (
    JoinRequest,
    Membership,
    MembershipState,
    Project,
    ProjectStatus,
    Site,
)
from ygg_api.projects.notify import send_invitation_email
from ygg_api.schema import ApiModel, EncryptedText

GIB = 2**30

Slug = Annotated[str, Field(pattern=r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")]
Title = Annotated[str, Field(min_length=1, max_length=200)]
Summary = Annotated[str, Field(max_length=2000)]
SiteName = Annotated[str, Field(min_length=1, max_length=200)]


class Quotas(ApiModel):
    storage_bytes: Annotated[int, Field(ge=0)] = 100 * GIB
    members: Annotated[int, Field(ge=1)] = 50
    processors: Annotated[int, Field(ge=0)] = 5

    @classmethod
    def of(cls, project: Project) -> Quotas:
        return cls(
            storage_bytes=project.quota_storage_bytes,
            members=project.quota_members,
            processors=project.quota_processors,
        )


class MemberFlags(ApiModel):
    can_upload: bool = False
    can_run_processors: bool = False


class MyMembership(ApiModel):
    """The caller's place in the project."""

    role: str
    site_id: uuid.UUID | None
    flags: MemberFlags
    permissions: list[Permission]
    """What the role and flags allow, before the project's status gates them."""

    @classmethod
    def of(cls, membership: Membership) -> MyMembership:
        flags = flags_of(membership)
        return cls(
            role=membership.role,
            site_id=membership.site_id,
            flags=MemberFlags(**{flag.value: flag in flags for flag in Flag}),
            permissions=sorted(permissions_of(membership.role, flags)),
        )


class StatusChange(ApiModel):
    since: datetime
    note: str | None


OPERATOR_STATUSES = frozenset(
    {ProjectStatus.SUSPENDED, ProjectStatus.READ_ONLY, ProjectStatus.ARCHIVED}
)


async def _status_changes(
    db: AsyncSession, projects: list[Project]
) -> dict[uuid.UUID, StatusChange]:
    """The latest move of each of ``projects`` that is suspended, read-only or archived to its
    status, read from its chain: the operator's date and note, which its members are shown."""
    wanted = {
        p.id: audit.status_action(p.status.value) for p in projects if p.status in OPERATOR_STATUSES
    }
    if not wanted:
        return {}
    rows = await db.execute(
        select(
            audit.AuditEvent.project_id,
            audit.AuditEvent.action,
            audit.AuditEvent.occurred_at,
            audit.AuditEvent.note,
        )
        .where(
            audit.AuditEvent.project_id.in_(list(wanted)),
            audit.AuditEvent.action.in_(set(wanted.values())),
        )
        .order_by(audit.AuditEvent.project_id, audit.AuditEvent.action, audit.AuditEvent.seq.desc())
        .distinct(audit.AuditEvent.project_id, audit.AuditEvent.action)
    )
    found: dict[uuid.UUID, StatusChange] = {}
    for project_id, action, occurred_at, note in rows:
        if project_id is not None and wanted.get(project_id) == action and project_id not in found:
            found[project_id] = StatusChange(since=occurred_at, note=note)
    return found


class ProjectOut(ApiModel):
    id: uuid.UUID
    slug: str
    title: str
    summary: str
    status: ProjectStatus
    quotas: Quotas
    manifest_version: int | None
    pipeline_version: int | None = None
    """The latest pipeline version (YGG1 1.14); null while the project's processors, if any,
    are still its manifest's entries."""
    epoch: int
    """The current key epoch; 0 until the project is keyed."""
    open: bool
    """Open, not end-to-end encrypted: the server holds the project key (spec §8). Clients take
    it from the log they verify, not from here, before wrapping any key to the server."""
    demo: bool
    """A demo project (spec §9): every demo account may view it without being a member."""
    public_tasks: list[str]
    """The manifest task IDs whose annotations a demo project shows its visitors (spec §9)."""
    banner_asset_id: uuid.UUID | None
    """The project's banner image (spec §4): an encrypted asset of role `banner`, the project's;
    null for none, when clients draw a generated one."""
    protocol: EncryptedText | None
    notes: EncryptedText | None
    created_at: datetime
    updated_at: datetime
    membership: MyMembership | None
    """Absent for a superadmin who is not a member. A demo account visiting a demo project has
    the role `visitor`, which reads only."""
    join_requested_at: datetime | None = None
    """For a visitor: when it asked to join, if it did and no admin has answered yet."""
    status_change: StatusChange | None = None
    """For a member of a suspended, read-only or archived project: when the operator set that
    status, and their note, if any (from the latest status event of the project's chain)."""

    @classmethod
    def of(
        cls,
        project: Project,
        membership: Membership | None,
        join_requested_at: datetime | None = None,
    ) -> ProjectOut:
        visiting = membership is not None and membership.role == VISITOR
        return cls(
            id=project.id,
            slug=project.slug,
            title=project.title,
            summary=project.summary,
            status=project.status,
            quotas=Quotas.of(project),
            manifest_version=project.manifest_version,
            pipeline_version=project.pipeline_version,
            epoch=project.epoch,
            open=project.open,
            demo=project.demo,
            public_tasks=list(project.public_tasks),
            banner_asset_id=project.banner_asset_id,
            protocol=_text(project.protocol),
            # Internal notes are members' only.
            notes=None if visiting else _text(project.notes),
            created_at=project.created_at,
            updated_at=project.updated_at,
            membership=MyMembership.of(membership) if membership else None,
            join_requested_at=join_requested_at,
        )


def _text(stored: dict[str, Any] | None) -> EncryptedText | None:
    return EncryptedText.model_validate(stored) if stored is not None else None


def _store(text: EncryptedText | None, project: Project) -> dict[str, Any] | None:
    """Ciphertext to store; it must use the current epoch."""
    if text is None:
        return None
    epochs.check_current(project, text.epoch)
    return text.model_dump(mode="json")


# --- Superadmin: create a shell ---------------------------------------------------------------


class CreateProject(ApiModel):
    slug: Slug
    """Unique URL name: lowercase letters, digits and inner hyphens."""
    title: Title
    summary: Summary = ""
    admin_email: Email
    """The first admin, who keys the project. Created as an account if needed."""
    quotas: Quotas = Field(default_factory=Quotas)


admin_router = APIRouter(prefix="/admin/projects", tags=["admin"])


async def create_shell(
    db: AsyncSession,
    body: CreateProject,
    *,
    actor_id: uuid.UUID | None,
    request_locale: str | None = None,
    from_request: bool = False,
) -> Project:
    """Create a project shell with `adminEmail` as its first admin and queue their email (the
    first admin's text: set the project up; ``from_request``: their request was approved, in the
    request form's language ``request_locale``); the caller commits. ``actor_id`` is the
    superadmin, or None for an operator's command."""
    admin = await get_or_create_user(db, body.admin_email)
    project = Project(
        id=uuid.uuid7(),
        slug=body.slug,
        title=body.title,
        summary=body.summary,
        quota_storage_bytes=body.quotas.storage_bytes,
        quota_members=body.quotas.members,
        quota_processors=body.quotas.processors,
        creator_id=admin.id,
    )
    db.add(project)
    try:
        await db.flush()
    except IntegrityError:
        raise ProblemError(409, "slug-taken", "Another project uses this slug.") from None
    db.add(
        Membership(
            project_id=project.id,
            user_id=admin.id,
            role=Role.ADMIN,
            state=MembershipState.ACTIVE,
        )
    )
    await jobs.defer(
        db,
        send_invitation_email,
        to=admin.email,
        project_title=project.title,
        role=Role.ADMIN.value,
        project_id=str(project.id),
        user_id=str(admin.id),
        locale=request_locale,
        first_admin="request" if from_request else "created",
    )
    await audit.append(
        db,
        audit.AuditAction.PROJECT_CREATE,
        actor_id=actor_id,
        object_id=project.id,
        project_id=project.id,
        instance=True,
    )
    return project


@admin_router.post("", status_code=201)
async def create_project(body: CreateProject, auth: Superadmin, db: Session) -> ProjectOut:
    """Create a project shell, make `adminEmail` its first admin (on-prem path) and email them."""
    project = await create_shell(db, body, actor_id=auth.user.id)
    await db.commit()
    await db.refresh(project)
    return ProjectOut.of(project, None)


# --- Members: projects ------------------------------------------------------------------------

router = APIRouter(prefix="/projects", tags=["projects"])


@router.get("")
async def list_projects(
    auth: CurrentAuth,
    db: Session,
    after: Annotated[uuid.UUID | None, Query(description="Return projects after this ID.")] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> list[ProjectOut]:
    """Projects the caller is an active member of, by ID; for a demo account, also the demo
    projects it may visit (spec §9), with the role `visitor`."""
    query = (
        select(Project, Membership)
        .join(Membership, Membership.project_id == Project.id)
        .where(Membership.user_id == auth.user.id, Membership.state == MembershipState.ACTIVE)
        .order_by(Project.id)
        .limit(limit)
    )
    if after is not None:
        query = query.where(Project.id > after)
    found = [(project, membership) for project, membership in await db.execute(query)]
    if auth.user.tier is AccountTier.DEMO:
        found += await _visits(db, auth.user, after, limit)
        found = sorted(found, key=lambda pair: pair[0].id)[:limit]
    requested = await _join_requests(db, auth.user, [p.id for p, m in found if m.role == VISITOR])
    changes = await _status_changes(db, [p for p, m in found if m.role != VISITOR])
    return [
        ProjectOut.of(p, m, requested.get(p.id)).model_copy(
            update={"status_change": changes.get(p.id)}
        )
        for p, m in found
    ]


async def _visits(
    db: AsyncSession, user: User, after: uuid.UUID | None, limit: int
) -> list[tuple[Project, Membership]]:
    """The demo projects a demo account may visit and is not an active member of."""
    member = select(Membership.project_id).where(
        Membership.user_id == user.id, Membership.state == MembershipState.ACTIVE
    )
    query = (
        select(Project)
        .where(
            Project.demo.is_(True),
            Project.open.is_(True),
            Project.status.in_(VISITOR_STATUSES),
            Project.id.not_in(member),
        )
        .order_by(Project.id)
        .limit(limit)
    )
    if after is not None:
        query = query.where(Project.id > after)
    return [(project, visitor_membership(project, user)) for project in await db.scalars(query)]


async def _join_requests(
    db: AsyncSession, user: User, project_ids: list[uuid.UUID]
) -> dict[uuid.UUID, datetime]:
    if not project_ids:
        return {}
    rows = await db.execute(
        select(JoinRequest.project_id, JoinRequest.created_at).where(
            JoinRequest.user_id == user.id, JoinRequest.project_id.in_(project_ids)
        )
    )
    return {project_id: created_at for project_id, created_at in rows}


@router.get("/{project_id}")
async def get_project(
    access: Annotated[ProjectAccess, allowed(Permission.PROJECT_READ, visitors=True)],
    auth: CurrentAuth,
    db: Session,
) -> ProjectOut:
    requested = await _join_requests(db, auth.user, [access.project.id]) if access.visitor else {}
    out = ProjectOut.of(access.project, access.membership, requested.get(access.project.id))
    if access.visitor:
        return out
    changes = await _status_changes(db, [access.project])
    return out.model_copy(update={"status_change": changes.get(access.project.id)})


class UpdateProject(ApiModel):
    """Members present are changed; `protocol` or `notes` set to null are removed."""

    title: Title | None = None
    summary: Summary | None = None
    protocol: EncryptedText | None = None
    notes: EncryptedText | None = None

    @model_validator(mode="after")
    def _plain_fields_not_null(self) -> Self:
        for name in ("title", "summary"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null")
        return self


@router.patch("/{project_id}")
async def update_project(
    body: UpdateProject,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT, lock=True)],
    auth: CurrentAuth,
    db: Session,
) -> ProjectOut:
    """Change the public fields and the encrypted protocol text and notes."""
    project = access.project
    changed = body.model_fields_set
    if "title" in changed and body.title is not None:
        project.title = body.title
    if "summary" in changed and body.summary is not None:
        project.summary = body.summary
    if "protocol" in changed:
        project.protocol = _store(body.protocol, project)
    if "notes" in changed:
        project.notes = _store(body.notes, project)
    await audit.append(
        db,
        audit.AuditAction.PROJECT_UPDATE,
        actor_id=auth.user.id,
        object_id=project.id,
        project_id=project.id,
    )
    await db.commit()
    await db.refresh(project)
    return ProjectOut.of(project, access.membership)


class Declarations(ApiModel):
    """What a project admin declares before keying a project (spec §7, §8)."""

    anonymization: Literal[True]
    """Only properly anonymized data will be distributed through the project (spec §7)."""
    unrecoverable_data: Literal[True]
    """The data cannot be recovered by anyone if every admin loses access (spec §8)."""


@router.post("/{project_id}/declarations", status_code=204)
async def declare(
    body: Declarations,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT)],
    auth: CurrentAuth,
    db: Session,
) -> Response:
    """Record the admin's declarations as a `project.declare` audit event."""
    await audit.append(
        db,
        audit.AuditAction.PROJECT_DECLARE,
        actor_id=auth.user.id,
        object_id=access.project.id,
        project_id=access.project.id,
    )
    await db.commit()
    return Response(status_code=204)


@router.get("/{project_id}/audit")
async def list_project_events(
    access: Annotated[ProjectAccess, allowed(Permission.AUDIT_READ)],
    db: Session,
    order: audit.Order = "asc",
    after: audit.AfterSeq = 0,
    before: audit.BeforeSeq = None,
    action: Annotated[
        list[audit.AuditAction] | None, Query(max_length=20, description="Only these actions.")
    ] = None,
    limit: audit.Limit = 100,
) -> list[audit.AuditEventOut]:
    """The project's audit chain, oldest first (or newest first with `order=desc`): who did what
    and when, for the project's admins only."""
    return await audit.list_chain(
        db,
        access.project.id,
        after,
        limit,
        access.site_scope,
        order=order,
        before=before,
        actions=[a.value for a in action or ()],
    )


# --- Sites ------------------------------------------------------------------------------------


class SiteIn(ApiModel):
    name: SiteName
    contact: EncryptedText | None = None


class SiteUpdate(ApiModel):
    """Members present are changed; `contact` set to null is removed."""

    name: SiteName | None = None
    contact: EncryptedText | None = None


class SiteOut(SiteIn):
    id: uuid.UUID
    created_at: datetime
    updated_at: datetime

    @classmethod
    def of(cls, site: Site) -> SiteOut:
        return cls(
            id=site.id,
            name=site.name,
            contact=_text(site.contact),
            created_at=site.created_at,
            updated_at=site.updated_at,
        )


async def _site(db: Session, project: Project, site_id: uuid.UUID) -> Site:
    site = await db.get(Site, site_id)
    if site is None or site.project_id != project.id:
        raise ProblemError(404, "not-found", "No such site.")
    return site


async def _flush_site(db: Session) -> None:
    try:
        await db.flush()
    except IntegrityError:
        raise ProblemError(409, "site-name-taken", "Another site has this name.") from None


@router.get("/{project_id}/sites")
async def list_sites(
    access: Annotated[ProjectAccess, allowed(Permission.PROJECT_READ, visitors=True)],
    db: Session,
) -> list[SiteOut]:
    """The project's sites; a visitor of a demo project gets their names only, without the
    contact details (spec §9)."""
    sites = await db.scalars(
        select(Site).where(Site.project_id == access.project.id).order_by(Site.id)
    )
    shown = [SiteOut.of(site) for site in sites]
    if access.visitor:
        return [site.model_copy(update={"contact": None}) for site in shown]
    return shown


@router.post("/{project_id}/sites", status_code=201)
async def create_site(
    body: SiteIn,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT, lock=True)],
    auth: CurrentAuth,
    db: Session,
) -> SiteOut:
    project = access.project
    site = Site(
        id=uuid.uuid7(),
        project_id=project.id,
        name=body.name,
        contact=_store(body.contact, project),
    )
    db.add(site)
    await _flush_site(db)
    await audit.append(
        db,
        audit.AuditAction.SITE_CREATE,
        actor_id=auth.user.id,
        object_id=site.id,
        project_id=project.id,
    )
    await db.commit()
    await db.refresh(site)
    return SiteOut.of(site)


@router.patch("/{project_id}/sites/{site_id}")
async def update_site(
    site_id: uuid.UUID,
    body: SiteUpdate,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT, lock=True)],
    auth: CurrentAuth,
    db: Session,
) -> SiteOut:
    project = access.project
    site = await _site(db, project, site_id)
    if body.name is not None:
        site.name = body.name
    if "contact" in body.model_fields_set:
        site.contact = _store(body.contact, project)
    await _flush_site(db)
    await audit.append(
        db,
        audit.AuditAction.SITE_UPDATE,
        actor_id=auth.user.id,
        object_id=site.id,
        project_id=project.id,
    )
    await db.commit()
    await db.refresh(site)
    return SiteOut.of(site)


@router.delete("/{project_id}/sites/{site_id}", status_code=204)
async def delete_site(
    site_id: uuid.UUID,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT, lock=True)],
    auth: CurrentAuth,
    db: Session,
) -> Response:
    """Delete a site that no member or data refers to."""
    project = access.project
    site = await _site(db, project, site_id)
    await db.delete(site)
    try:
        await db.flush()
    except IntegrityError:
        raise ProblemError(
            409, "site-in-use", "Members or data still refer to this site."
        ) from None
    await audit.append(
        db,
        audit.AuditAction.SITE_DELETE,
        actor_id=auth.user.id,
        object_id=site_id,
        project_id=project.id,
    )
    await db.commit()
    return Response(status_code=204)
