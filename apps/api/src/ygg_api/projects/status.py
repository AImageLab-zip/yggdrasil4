"""Project lifecycle (spec §13): which status may follow which.

``shell → keyed → active`` follows the keys (WP-10). Superadmins set read-only, archive,
suspend and resume (WP-32). Suspension remembers the status it interrupted, and resuming
restores exactly that one.
"""

import uuid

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
    S.ARCHIVED: frozenset({S.READ_ONLY, S.SUSPENDED}),
    S.SUSPENDED: frozenset(),  # Only back to `resume_status`.
}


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
) -> None:
    """Move ``project`` (locked by the caller) to ``to`` and audit it; the caller commits.

    ``instance`` also records the change in the instance chain (superadmin actions). Callers
    check the preconditions of ``keyed`` and ``active`` themselves.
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
    )
