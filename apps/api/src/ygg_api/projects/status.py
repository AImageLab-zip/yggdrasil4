"""Project lifecycle (spec §13): which status may follow which.

``shell → keyed → active`` follows the keys. Superadmins set read-only, archive,
suspend and resume. Suspension remembers the status it interrupted, and resuming
restores exactly that one. An archive of a project that was never active goes back to the
status it had (``shell`` or ``keyed``, which its key tells apart: ``restore_status``).
"""

import uuid
from collections.abc import Collection

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit
from ygg_api.errors import ProblemError
from ygg_api.projects.models import Project, ProjectStatus

S = ProjectStatus

TRANSITIONS: dict[ProjectStatus, frozenset[ProjectStatus]] = {
    S.SHELL: frozenset({S.KEYED, S.ARCHIVED, S.SUSPENDED}),
    S.KEYED: frozenset({S.ACTIVE, S.ARCHIVED, S.SUSPENDED}),
    S.ACTIVE: frozenset({S.READ_ONLY, S.ARCHIVED, S.SUSPENDED}),
    S.READ_ONLY: frozenset({S.ACTIVE, S.ARCHIVED, S.SUSPENDED}),
    S.ARCHIVED: frozenset({S.SHELL, S.KEYED, S.READ_ONLY, S.SUSPENDED}),
    S.SUSPENDED: frozenset(),  # Only back to `resume_status`.
}


async def ever_active(db: AsyncSession, project_ids: Collection[uuid.UUID]) -> set[uuid.UUID]:
    """The projects of ``project_ids`` that were active at some time, as their own chains record
    (`set_status` appends ``project.active`` on every activation)."""
    if not project_ids:
        return set()
    rows = await db.scalars(
        select(audit.AuditEvent.project_id)
        .where(
            audit.AuditEvent.project_id.in_(project_ids),
            audit.AuditEvent.action == audit.status_action(S.ACTIVE.value),
        )
        .distinct()
    )
    return {project_id for project_id in rows if project_id is not None}


def restore_status(project: Project) -> ProjectStatus:
    """The status a never-active archived project had: ``keyed`` once it has a key."""
    return S.KEYED if project.epoch > 0 else S.SHELL


def can_move(project: Project, to: ProjectStatus) -> bool:
    if project.status is S.SUSPENDED:
        return to is project.resume_status
    return to in TRANSITIONS[project.status]


async def set_status(
    db: AsyncSession,
    project: Project,
    to: ProjectStatus,
    *,
    actor_id: uuid.UUID | None,
    instance: bool,
    note: str | None = None,
) -> None:
    """Move ``project`` (locked by the caller) to ``to`` and audit it; the caller commits.

    ``instance`` also records the change in the instance chain (superadmin actions); ``note`` is
    the superadmin's reason, plaintext in both chains. Callers check the preconditions of
    ``keyed`` and ``active`` themselves.
    """
    if not can_move(project, to):
        raise ProblemError(
            409,
            "status-transition",
            f"A {project.status.value} project cannot become {to.value}.",
        )
    project.resume_status = project.status if to is S.SUSPENDED else None
    project.status = to
    await audit.append(
        db,
        audit.status_action(to.value),
        actor_id=actor_id,
        object_id=project.id,
        project_id=project.id,
        instance=instance,
        note=note,
    )
