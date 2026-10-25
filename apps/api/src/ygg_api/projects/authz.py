"""Project authorization: one check, ``require``, for every project route (architecture §7).

A member's permissions are their role's bundle (spec §2) plus what their per-member flags add.
The project's status then gates them: read-only and not-yet-active projects refuse data writes,
archived ones allow only reads, suspended ones nothing. Site-scoped members act only on their
site; admins see every site. Superadmins are not members, so ``require`` refuses them unless a
project admin made them one.
"""

import uuid
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from fastapi import Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.auth.models import User
from ygg_api.auth.sessions import CurrentAuth
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.projects.models import Membership, MembershipState, Project, ProjectStatus


class Permission(StrEnum):
    PROJECT_READ = "project.read"
    """See the project, its sites, signed log, manifests and audit chain."""
    USAGE_READ = "usage.read"
    """See usage metadata: storage, counts, activity, members."""
    DATA_READ = "data.read"
    """Decrypt and view images and annotations (receive key wraps)."""
    MANIFEST_EDIT = "manifest.edit"
    """Edit the manifest and the project's settings: public fields, encrypted texts, sites."""
    MEMBERS_MANAGE = "members.manage"
    """Invite, remove and change roles of members; sign log records."""
    DATA_UPLOAD = "data.upload"
    ANNOTATIONS_WRITE = "annotations.write"
    ANNOTATIONS_CONSENSUS = "annotations.consensus"
    """Record and revise a consensus of readers' annotations, an adjudicator's pick included
    (admins; spec §6)."""
    PROCESSORS_MANAGE = "processors.manage"
    """Authorize processors."""
    JOBS_RUN = "jobs.run"
    DATA_EXPORT = "data.export"
    """Create, list and cancel exports, and register export workers (admins only; spec §14)."""


class Role(StrEnum):
    ADMIN = "admin"
    ANNOTATOR = "annotator"
    VIEWER = "viewer"


class Flag(StrEnum):
    """Per-member flags; the values are `Membership` column names."""

    CAN_UPLOAD = "can_upload"
    CAN_RUN_PROCESSORS = "can_run_processors"


ROLE_PERMISSIONS: dict[Role, frozenset[Permission]] = {
    Role.ADMIN: frozenset(Permission),
    Role.ANNOTATOR: frozenset(
        {Permission.PROJECT_READ, Permission.DATA_READ, Permission.ANNOTATIONS_WRITE}
    ),
    Role.VIEWER: frozenset({Permission.PROJECT_READ, Permission.DATA_READ}),
}

FLAG_PERMISSIONS: dict[tuple[Role, Flag], Permission] = {
    (Role.ANNOTATOR, Flag.CAN_UPLOAD): Permission.DATA_UPLOAD,
    (Role.ANNOTATOR, Flag.CAN_RUN_PROCESSORS): Permission.JOBS_RUN,
}
"""What a flag adds to a role. A flag on any other role adds nothing."""

READS = frozenset({Permission.PROJECT_READ, Permission.USAGE_READ, Permission.DATA_READ})
EXPORTS = frozenset({Permission.DATA_EXPORT})
"""Exports read data out of a project with keys: allowed while it is `active`, `read-only` or
`archived` (how data leaves an archived project), never before it is active or while suspended
(architecture §18)."""
DATA_WRITES = frozenset(
    {
        Permission.DATA_UPLOAD,
        Permission.ANNOTATIONS_WRITE,
        Permission.ANNOTATIONS_CONSENSUS,
        Permission.JOBS_RUN,
    }
)
ADMIN_WRITES = frozenset(Permission) - READS - DATA_WRITES - EXPORTS

STATUS_ALLOWS: dict[ProjectStatus, frozenset[Permission]] = {
    ProjectStatus.SHELL: READS | ADMIN_WRITES,
    ProjectStatus.KEYED: READS | ADMIN_WRITES,
    ProjectStatus.ACTIVE: frozenset(Permission),
    ProjectStatus.READ_ONLY: READS | ADMIN_WRITES | EXPORTS,
    ProjectStatus.ARCHIVED: READS | EXPORTS,
    ProjectStatus.SUSPENDED: frozenset(),
}
"""What each status lets members do at all, whatever their role."""


def permissions_of(role: str, flags: set[Flag]) -> frozenset[Permission]:
    """The permissions of ``role`` (an unknown role has none) with ``flags`` set."""
    try:
        bundle = Role(role)
    except ValueError:
        return frozenset()
    added = {FLAG_PERMISSIONS[bundle, flag] for flag in flags if (bundle, flag) in FLAG_PERMISSIONS}
    return ROLE_PERMISSIONS[bundle] | added


def flags_of(membership: Membership) -> set[Flag]:
    return {flag for flag in Flag if getattr(membership, flag.value)}


@dataclass(frozen=True)
class ProjectAccess:
    """What ``require`` established: the project, the caller's membership and permissions."""

    project: Project
    membership: Membership
    permissions: frozenset[Permission]

    @property
    def site_scope(self) -> uuid.UUID | None:
        """The only site the caller may act on, or None for every site."""
        return None if self.membership.role == Role.ADMIN else self.membership.site_id

    def check_site(self, site_id: uuid.UUID) -> None:
        if self.site_scope is not None and self.site_scope != site_id:
            raise ProblemError(403, "site-scope", "Your membership is limited to another site.")

    def demand(self, permission: Permission) -> None:
        """Check one more permission, as ``require`` checks its own: role, then status."""
        if permission not in self.permissions:
            raise ProblemError(403, "forbidden", f"Your role does not allow {permission.value}.")
        if permission not in STATUS_ALLOWS[self.project.status]:
            raise ProblemError(
                409,
                "project-status",
                f"The project is {self.project.status.value}; this is not allowed.",
            )


async def require(
    db: AsyncSession,
    user: User,
    permission: Permission,
    project_id: uuid.UUID,
    site_id: uuid.UUID | None = None,
    *,
    lock: bool = False,
) -> ProjectAccess:
    """Check that ``user`` may use ``permission`` in the project (and on ``site_id``).

    Non-members get 404, as if the project did not exist. ``lock`` takes the project row
    ``FOR UPDATE`` for the rest of the transaction, serializing writes that depend on it.
    """
    query = (
        select(Project, Membership)
        .join(Membership, Membership.project_id == Project.id)
        .where(
            Project.id == project_id,
            Membership.user_id == user.id,
            Membership.state == MembershipState.ACTIVE,
        )
    )
    if lock:
        query = query.with_for_update(of=Project)
    row = (await db.execute(query)).one_or_none()
    if row is None:
        raise ProblemError(404, "not-found", "No such project.")
    project, membership = row
    access = ProjectAccess(
        project, membership, permissions_of(membership.role, flags_of(membership))
    )
    access.demand(permission)
    if site_id is not None:
        access.check_site(site_id)
    return access


def allowed(permission: Permission, *, lock: bool = False) -> Any:
    """``require`` as a route dependency on the ``project_id`` path parameter:
    ``access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT)]``."""

    async def dependency(project_id: uuid.UUID, auth: CurrentAuth, db: Session) -> ProjectAccess:
        return await require(db, auth.user, permission, project_id, lock=lock)

    return Depends(dependency)
