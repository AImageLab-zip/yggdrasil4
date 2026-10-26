"""Research options of a task (manifest, since 1.38.0; spec §6), all off unless the manifest asks:

- **Randomised AI help** (`randomAssist`): AI help with the task, its interactive processors'
  tools and processors' annotations of it, is offered on a seeded random share of its items and
  withheld on the others. An item's arm is a hash of the project, the task, the seed and the
  target, so the server, clients and anyone holding the manifest compute the same arms (`offered`
  here, `withheld` as SQL). On a withheld item an annotator sees no processor's annotation of the
  task until they have submitted their own (`independence.visible_to`); clients do not offer the
  task's interactive tools there.
- **Known answers** (`knownAnswers`): an admin's annotation of such a task, unless the admin is
  one of the task's assignees, is a known answer (`Annotation.reference`), flagged when it is
  created. It is no reader's and annotators never see it.
- **Self-rated confidence** (`confidenceOf`): a task of its own, an ordinal scale bound like the
  task it rates; the manifest rules check it (`projects.manifests`) and nothing else here differs.

Like independence, these are workflow guarantees: the payloads stay encrypted under keys every
member holds.
"""

import hashlib
import uuid
from typing import Any

from sqlalchemy import ColumnElement, String, cast, func, literal
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api.annotations import assignments, tasks
from ygg_api.annotations.models import Annotation
from ygg_api.projects.authz import ProjectAccess, Role

_SPAN = 1 << 64


def random_assist(task: tasks.Json) -> tuple[int, int] | None:
    """The per cent of items offered AI help and the seed, for a task that randomises it."""
    options = task.get("randomAssist")
    if not isinstance(options, dict):
        return None
    return int(options["percent"]), int(options.get("seed", 0))


def _prefix(project_id: uuid.UUID, task: tasks.Json, seed: int) -> str:
    return f"assist|{project_id}|{task['id']}|{seed}|"


def _threshold(percent: int) -> int:
    return percent * _SPAN // 100


def offered(project_id: uuid.UUID, task: tasks.Json, target_id: uuid.UUID) -> bool:
    """Whether AI help with ``task`` is offered on ``target_id`` (always, unless it is
    randomised): the first 8 bytes of SHA-256(`assist|{project}|{task}|{seed}|{target}`), as a
    big-endian integer, are below `percent` per cent of 2^64."""
    options = random_assist(task)
    if options is None:
        return True
    percent, seed = options
    digest = hashlib.sha256(f"{_prefix(project_id, task, seed)}{target_id}".encode()).digest()
    return int.from_bytes(digest[:8], "big") < _threshold(percent)


def withheld(
    project_id: uuid.UUID, task: tasks.Json, target: Any = Annotation.target_id
) -> ColumnElement[bool]:
    """Whether AI help with ``task`` is withheld on ``target`` (by default the `Annotation`
    row's), as SQL (``task`` randomises it): the hash of `offered`, its first 8 bytes compared
    as bytes."""
    percent, seed = random_assist(task) or (100, 0)
    text = literal(_prefix(project_id, task, seed), String) + cast(target, String)
    head = func.substr(func.sha256(func.convert_to(text, "UTF8")), 1, 8)
    return head >= _threshold(percent).to_bytes(8, "big")


def known_answers(task: tasks.Json | None) -> bool:
    """Whether ``task`` takes known answers."""
    return bool(task is not None and task.get("knownAnswers", False))


async def gives_known_answer(
    db: AsyncSession, access: ProjectAccess, task: tasks.Json | None, user_id: uuid.UUID
) -> bool:
    """Whether a new annotation of ``task`` by the caller is a known answer: the task takes
    known answers and the caller is an admin who is not one of its assignees."""
    if task is None or not known_answers(task) or access.membership.role != Role.ADMIN:
        return False
    if not assignments.assigned_task(task):
        return True
    return user_id not in await assignments.assignees(db, access.project.id, task["id"])
