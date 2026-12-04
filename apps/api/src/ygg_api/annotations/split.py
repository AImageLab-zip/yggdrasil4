"""Item split: which annotators read which items of a task (manifest `split`, spec §6).

A task with a `split` gives each of its items its own readers, chosen from the task's pool:
its assignees when only assigned members annotate it (`assignment: "assigned"`), otherwise
every active member with the annotator role. The design says how many readers an item takes:

- `everyone`: every annotator of the pool reads every item;
- `balanced`: each item takes the task's `readers`, spread so that loads differ by at most one;
- `overlap`: `overlap` per cent of the items (chosen by the seed) take two readers, the rest one;
- `site`: as `balanced`, among the pool's annotators scoped to the item's site (or, for a site
  none of them is scoped to, among those of every site).

The split is stored, one row per item and reader (`item_assignments`: plaintext the server
already knows, spec §4), and computed by the server, which needs no answer for it. It is
**deterministic**: an item's position comes from a hash of the project, the task, the seed and
the item's ID, ties between annotators from a hash with the annotator's ID, so the same items,
pool and seed give the same split. It is **incremental**: new items are added to the least
loaded readers; when the pool changes (annotators join or leave), the items nobody started are
rebalanced, and the work already started (an annotation of the reader's on the item) keeps its
reader. Changing the design, the readers, the overlap or the seed recomputes every item nobody
started from scratch.

**Correctors** (`split.correctors`, with the task's `correction` stage): the split also gives each
item that many correctors, chosen the same way among the item's eligible annotators who do not
read it, with loads of their own. Only they correct the item. A correction already started keeps
its corrector, who is never made a reader of that item. Rows carry their stage (`reader` or
`corrector`); an annotator is one or the other on an item, never both.

Nothing triggers it: the queue, the write check and the split listing bring it up to date
(`ensure`) when its fingerprint (the design, the pool and the live items) changed since the
last time, under a transaction-level advisory lock.
"""

import hashlib
import json
import math
import uuid
from collections.abc import Callable, Iterable, Mapping, Set
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter
from sqlalchemy import CheckConstraint, DateTime, ForeignKey, String, delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from ygg_api.annotations import assignments, tasks
from ygg_api.annotations.models import FIRST_READING, Annotation, AnnotationStatus
from ygg_api.data.models import Asset, Patient, Series, Study
from ygg_api.db import Base, Session
from ygg_api.projects.authz import (
    Permission,
    ProjectAccess,
    Role,
    allowed,
    flags_of,
    permissions_of,
)
from ygg_api.projects.models import Membership, MembershipState, Project
from ygg_api.schema import ApiModel

SPLIT_LEVELS = ("patient", "study", "series", "asset")
DESIGNS = ("everyone", "balanced", "overlap", "site")
READER = "reader"
CORRECTOR = "corrector"


class ItemAssignment(Base):
    __tablename__ = "item_assignments"
    __table_args__ = (CheckConstraint("stage IN ('reader', 'corrector')", name="stage"),)

    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    target_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    stage: Mapped[str] = mapped_column(String(16), server_default=READER)
    """`reader`, or `corrector` (the split's `correctors`)."""
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TaskSplit(Base):
    """What the stored split of a task was computed from."""

    __tablename__ = "task_splits"

    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    design: Mapped[str] = mapped_column(String(64))
    """SHA-256 (hex) of the design: `split` and `readers`."""
    fingerprint: Mapped[str] = mapped_column(String(64))
    """SHA-256 (hex) of the design, the pool and the live items."""
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


def split_of(task: tasks.Json) -> dict[str, Any] | None:
    """The task's split, when it has one at a level items are split at."""
    split = task.get("split")
    if not isinstance(split, dict) or task.get("level") not in SPLIT_LEVELS:
        return None
    return split if split.get("design") in DESIGNS else None


def correctors_of(task: tasks.Json) -> int:
    """How many correctors the split gives each item of ``task``: 0 for none assigned (a task
    without a split, without a correction stage, or a split without `correctors`)."""
    split = split_of(task)
    if split is None or not task.get("correction", False) or split.get("design") == "everyone":
        return 0
    return int(split.get("correctors", 0))


# --- The computation (pure) -------------------------------------------------------------------


@dataclass(frozen=True)
class Design:
    design: str
    readers: int
    overlap: int
    seed: int
    salt: str
    """The project and task IDs: two tasks or projects split the same items differently."""
    correctors: int = 0
    """Correctors per item (`split.correctors`); 0: none assigned."""

    def hash(self, *parts: object) -> int:
        raw = "|".join([self.salt, str(self.seed), *(str(part) for part in parts)]).encode()
        return int.from_bytes(hashlib.sha256(raw).digest()[:8], "big")


def design_of(project_id: uuid.UUID, task: tasks.Json) -> Design:
    split = split_of(task) or {}
    return Design(
        design=str(split.get("design", "balanced")),
        readers=int(task.get("readers", 1)),
        overlap=int(split.get("overlap", 0)),
        seed=int(split.get("seed", 0)),
        salt=f"{project_id}|{task['id']}",
        correctors=correctors_of(task),
    )


def _eligible_of(
    design: Design,
    items: Mapping[uuid.UUID, uuid.UUID | None],
    pool: Mapping[uuid.UUID, uuid.UUID | None],
) -> Callable[[uuid.UUID], list[uuid.UUID]]:
    """The annotators of ``pool`` an item may take, sorted: every one, or for `site` those of the
    item's site (those of every site for a site none of them is scoped to)."""
    users = sorted(pool)
    unscoped = [user for user in users if pool[user] is None]
    by_site: dict[uuid.UUID, list[uuid.UUID]] = {}
    for user in users:
        site = pool[user]
        if site is not None:
            by_site.setdefault(site, []).append(user)

    def eligible(item: uuid.UUID) -> list[uuid.UUID]:
        if design.design != "site":
            return users
        site = items[item]
        return by_site.get(site, unscoped) if site is not None else unscoped

    return eligible


def _assign(
    design: Design,
    order: list[uuid.UUID],
    users: list[uuid.UUID],
    eligible: Callable[[uuid.UUID], list[uuid.UUID]],
    need: Callable[[int, uuid.UUID], int],
    existing: Mapping[uuid.UUID, Iterable[uuid.UUID]],
    started: set[tuple[uuid.UUID, uuid.UUID]],
) -> dict[uuid.UUID, set[uuid.UUID]]:
    """Who takes each item of ``order``: ``need`` of its ``eligible`` annotators, keeping the
    ``existing`` ones that still fit and whoever ``started`` it, balancing the loads."""
    started_by: dict[uuid.UUID, set[uuid.UUID]] = {}
    for item, user in started:
        started_by.setdefault(item, set()).add(user)
    chosen_by: dict[uuid.UUID, set[uuid.UUID]] = {}
    load = dict.fromkeys(users, 0)
    for item in order:
        allowed_here = set(eligible(item))
        kept = {
            user
            for user in existing.get(item, ())
            if (item, user) in started or user in allowed_here
        } | started_by.get(item, set())
        chosen_by[item] = kept
        for user in kept:
            if user in load:
                load[user] += 1

    def tie(item: uuid.UUID, user: uuid.UUID) -> tuple[int, int, uuid.UUID]:
        return (load[user], design.hash(item, user), user)

    # Too many (fewer needed now): drop unstarted ones, the most loaded first.
    for index, item in enumerate(order):
        chosen = chosen_by[item]
        while len(chosen) > need(index, item):
            droppable = [user for user in chosen if (item, user) not in started and user in load]
            if not droppable:
                break
            user = max(droppable, key=lambda u: tie(item, u))
            chosen.discard(user)
            load[user] -= 1

    # Too few: the least loaded eligible annotators.
    for index, item in enumerate(order):
        chosen = chosen_by[item]
        while len(chosen) < need(index, item):
            free = [user for user in eligible(item) if user not in chosen]
            if not free:
                break
            user = min(free, key=lambda u: tie(item, u))
            chosen.add(user)
            load[user] += 1

    # Balance: move unstarted items from one annotator to an eligible one with two or more fewer.
    moved = True
    while moved:
        moved = False
        for item in order:
            chosen = chosen_by[item]
            for user in sorted(chosen, key=lambda u: (-load.get(u, 0), u)):
                if (item, user) in started or user not in load:
                    continue
                free = [other for other in eligible(item) if other not in chosen]
                if not free:
                    continue
                other = min(free, key=lambda u: tie(item, u))
                if load[other] + 1 < load[user]:
                    chosen.discard(user)
                    chosen.add(other)
                    load[user] -= 1
                    load[other] += 1
                    moved = True
                    break

    # Chains: when no single move helps (each item only some annotators may take, as correctors
    # among an item's non-readers), pass items along a path of annotators, each giving one
    # unstarted item to the next, from a loaded one to one with two or more fewer. The loads
    # in between stay the same; repeated until no path is left, the loads are as even as the
    # eligibility allows.
    while _shift_along_a_path(order, eligible, chosen_by, load, started):
        pass
    return chosen_by


def _shift_along_a_path(
    order: list[uuid.UUID],
    eligible: Callable[[uuid.UUID], list[uuid.UUID]],
    chosen_by: dict[uuid.UUID, set[uuid.UUID]],
    load: dict[uuid.UUID, int],
    started: set[tuple[uuid.UUID, uuid.UUID]],
) -> bool:
    """Move items along one path (breadth first, in a deterministic order) from the most loaded
    annotator that has one to an annotator with at least two fewer; False when there is none."""
    if not load:
        return False
    # Only an annotator with two or more than the least loaded can start a path.
    lowest = min(load.values())
    sources = sorted((u for u in load if load[u] >= lowest + 2), key=lambda u: (-load[u], u))
    if not sources:
        return False
    held: dict[uuid.UUID, list[uuid.UUID]] = {user: [] for user in load}
    for item in order:
        for user in sorted(chosen_by[item]):
            if user in held and (item, user) not in started:
                held[user].append(item)
    for source in sources:
        came_from: dict[uuid.UUID, tuple[uuid.UUID, uuid.UUID]] = {}
        frontier = [source]
        seen = {source}
        target = None
        while frontier and target is None:
            following: list[uuid.UUID] = []
            for user in frontier:
                for item in held[user]:
                    for other in eligible(item):
                        if other in seen or other not in load or other in chosen_by[item]:
                            continue
                        seen.add(other)
                        came_from[other] = (user, item)
                        if load[other] + 1 < load[source]:
                            target = other
                            break
                        following.append(other)
                    if target is not None:
                        break
                if target is not None:
                    break
            frontier = following
        if target is None:
            continue
        # Walk back: each annotator on the path takes the item of the one before.
        user = target
        while user != source:
            giver, item = came_from[user]
            chosen_by[item].discard(giver)
            chosen_by[item].add(user)
            user = giver
        load[source] -= 1
        load[target] += 1
        return True
    return False


def compute(
    design: Design,
    items: Mapping[uuid.UUID, uuid.UUID | None],
    pool: Mapping[uuid.UUID, uuid.UUID | None],
    existing: Mapping[uuid.UUID, Iterable[uuid.UUID]],
    started: set[tuple[uuid.UUID, uuid.UUID]],
    barred: Set[tuple[uuid.UUID, uuid.UUID]] = frozenset(),
) -> dict[uuid.UUID, set[uuid.UUID]]:
    """The readers of each item: ``items`` and ``pool`` map IDs to sites, ``existing`` is the
    stored split (the one to keep where it still fits), ``started`` the (item, reader) pairs
    with the reader's annotation, ``barred`` the (item, annotator) pairs never to make readers
    (a correction started). Deterministic for the same arguments."""
    order = sorted(items, key=lambda item: (design.hash(item), item))
    within = _eligible_of(design, items, pool)

    def eligible(item: uuid.UUID) -> list[uuid.UUID]:
        return [user for user in within(item) if (item, user) not in barred]

    doubled = math.ceil(len(order) * design.overlap / 100)

    def need(index: int, item: uuid.UUID) -> int:
        available = len(eligible(item))
        match design.design:
            case "everyone":
                return available
            case "overlap":
                return min(2 if index < doubled else 1, available)
        return min(design.readers, available)

    # Whoever started an item reads it, assigned or not (work from before the split included).
    return _assign(
        design,
        order,
        sorted(pool),
        eligible,
        need,
        existing,
        {(item, user) for item, user in started if item in items},
    )


def compute_correctors(
    design: Design,
    items: Mapping[uuid.UUID, uuid.UUID | None],
    pool: Mapping[uuid.UUID, uuid.UUID | None],
    readers: Mapping[uuid.UUID, set[uuid.UUID]],
    existing: Mapping[uuid.UUID, Iterable[uuid.UUID]],
    started: set[tuple[uuid.UUID, uuid.UUID]],
) -> dict[uuid.UUID, set[uuid.UUID]]:
    """The correctors of each item (``design.correctors`` of them; none when 0): its eligible
    annotators who do not read it (``readers``, as ``compute`` gave them), balanced on loads of
    their own. ``existing`` is the stored correctors, ``started`` the (item, corrector) pairs
    with the corrector's correction, which keep it."""
    if design.correctors <= 0:
        return {}
    order = sorted(items, key=lambda item: (design.hash("correct", item), item))
    within = _eligible_of(design, items, pool)

    def eligible(item: uuid.UUID) -> list[uuid.UUID]:
        reads = readers.get(item, set())
        return [user for user in within(item) if user not in reads]

    def need(_index: int, item: uuid.UUID) -> int:
        return min(design.correctors, len(eligible(item)))

    return _assign(
        design,
        order,
        sorted(pool),
        eligible,
        need,
        existing,
        {(item, user) for item, user in started if item in items},
    )


# --- Reading and storing ----------------------------------------------------------------------

_MODELS: dict[str, Any] = {"patient": Patient, "study": Study, "series": Series, "asset": Asset}


async def _items(
    db: AsyncSession, project: Project, task: tasks.Json
) -> dict[uuid.UUID, uuid.UUID | None]:
    from ygg_api.annotations.progress import targets_of
    from ygg_api.annotations.service import Scope

    targets = targets_of(task["level"], task.get("modality"), Scope(project, None))
    if targets is None:
        return {}
    found = targets.subquery()
    model = _MODELS[task["level"]]
    rows = await db.execute(
        select(found.c.target, model.site_id).join(model, model.id == found.c.target)
    )
    return {target: site for target, site in rows}


async def _pool(
    db: AsyncSession, project: Project, task: tasks.Json
) -> dict[uuid.UUID, uuid.UUID | None]:
    members = await db.scalars(
        select(Membership).where(
            Membership.project_id == project.id, Membership.state == MembershipState.ACTIVE
        )
    )
    assigned = (
        await assignments.assignees(db, project.id, task["id"])
        if assignments.assigned_task(task)
        else None
    )
    pool: dict[uuid.UUID, uuid.UUID | None] = {}
    for member in members:
        if Permission.ANNOTATIONS_WRITE not in permissions_of(member.role, flags_of(member)):
            continue
        if assigned is None and member.role != Role.ANNOTATOR:
            continue
        if assigned is not None and member.user_id not in assigned:
            continue
        # Admins see every site whatever their scope says.
        pool[member.user_id] = member.site_id if member.role == Role.ANNOTATOR else None
    return pool


def _digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


async def ensure(db: AsyncSession, project: Project, task: tasks.Json) -> None:
    """Bring the stored split of ``task`` up to date (nothing for a task without a split).
    Writes in the caller's transaction, which must commit."""
    if split_of(task) is None:
        return
    await db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"split|{project.id}|{task['id']}"},
    )
    design = design_of(project.id, task)
    # The readers' design: `correctors` changes no reader.
    reading = {key: value for key, value in (split_of(task) or {}).items() if key != "correctors"}
    design_hash = _digest([reading, design.readers])
    items = await _items(db, project, task)
    pool = await _pool(db, project, task)
    parts: list[object] = [
        design_hash,
        sorted(f"{user}|{site}" for user, site in pool.items()),
        sorted(f"{item}|{site}" for item, site in items.items()),
    ]
    if design.correctors:
        parts.append(["correctors", design.correctors])
    fingerprint = _digest(parts)
    stored = await db.get(TaskSplit, (project.id, task["id"]))
    if stored is not None and stored.fingerprint == fingerprint:
        return
    rows = await db.execute(
        select(ItemAssignment.target_id, ItemAssignment.user_id, ItemAssignment.stage).where(
            ItemAssignment.project_id == project.id, ItemAssignment.task_id == task["id"]
        )
    )
    existing: dict[uuid.UUID, set[uuid.UUID]] = {}
    existing_correctors: dict[uuid.UUID, set[uuid.UUID]] = {}
    stages: dict[tuple[uuid.UUID, uuid.UUID], str] = {}
    for target, user, stage in rows:
        (existing_correctors if stage == CORRECTOR else existing).setdefault(target, set()).add(
            user
        )
        stages[(target, user)] = stage
    started = await _started(db, project, task["id"])
    correcting = await _started(db, project, task["id"], corrections=True)
    kept = (
        existing
        if stored is not None and stored.design == design_hash
        else {
            target: {user for user in users if (target, user) in started}
            for target, users in existing.items()
        }
    )
    readers = compute(design, items, pool, kept, started, correcting)
    correctors = compute_correctors(design, items, pool, readers, existing_correctors, correcting)
    wanted: dict[tuple[uuid.UUID, uuid.UUID], str] = {}
    for stage, chosen in ((CORRECTOR, correctors), (READER, readers)):
        for target, users in chosen.items():
            for user in users:
                wanted[(target, user)] = stage
    for (target, user), stage in stages.items():
        if wanted.get((target, user)) == stage:
            continue
        await db.execute(
            delete(ItemAssignment).where(
                ItemAssignment.project_id == project.id,
                ItemAssignment.task_id == task["id"],
                ItemAssignment.target_id == target,
                ItemAssignment.user_id == user,
            )
        )
    for (target, user), stage in wanted.items():
        if stages.get((target, user)) == stage:
            continue
        db.add(
            ItemAssignment(
                project_id=project.id,
                task_id=task["id"],
                target_id=target,
                user_id=user,
                stage=stage,
            )
        )
    if stored is None:
        db.add(
            TaskSplit(
                project_id=project.id,
                task_id=task["id"],
                design=design_hash,
                fingerprint=fingerprint,
            )
        )
    else:
        stored.design = design_hash
        stored.fingerprint = fingerprint
    await db.flush()


async def ensure_all(db: AsyncSession, project: Project, document: tasks.Json | None) -> bool:
    """``ensure`` for every task of ``document`` with a split; whether there was one."""
    found = False
    for task in tasks.tasks_of(document).values():
        if split_of(task) is not None:
            found = True
            await ensure(db, project, task)
    return found


async def _started(
    db: AsyncSession, project: Project, task_id: str, *, corrections: bool = False
) -> set[tuple[uuid.UUID, uuid.UUID]]:
    """The (item, member) pairs with the member's reading of the item, or with
    ``corrections`` their correction of it."""
    rows = await db.execute(
        select(Annotation.target_id, Annotation.author_user_id)
        .where(
            Annotation.project_id == project.id,
            Annotation.task_id == task_id,
            Annotation.author_user_id.is_not(None),
            Annotation.deleted_at.is_(None),
            Annotation.consensus.is_(None),
            Annotation.dataset.is_(None),
            Annotation.correction.is_(corrections),
            Annotation.reference.is_(False),
            Annotation.reading == FIRST_READING,
        )
        .distinct()
    )
    return {(target, user) for target, user in rows if user is not None}


async def _assigned(
    db: AsyncSession,
    project: Project,
    task: tasks.Json,
    target_id: uuid.UUID,
    user_id: uuid.UUID,
    stage: str,
) -> bool:
    async def stored() -> bool:
        return (
            await db.scalar(
                select(ItemAssignment.user_id).where(
                    ItemAssignment.project_id == project.id,
                    ItemAssignment.task_id == task["id"],
                    ItemAssignment.target_id == target_id,
                    ItemAssignment.user_id == user_id,
                    ItemAssignment.stage == stage,
                )
            )
            is not None
        )

    if await stored():
        return True
    await ensure(db, project, task)
    return await stored()


async def is_reader(
    db: AsyncSession, project: Project, task: tasks.Json, target_id: uuid.UUID, user_id: uuid.UUID
) -> bool:
    """Whether the split makes ``user_id`` a reader of the item ``target_id`` of ``task``
    (brought up to date first when it does not)."""
    return await _assigned(db, project, task, target_id, user_id, READER)


async def is_corrector(
    db: AsyncSession, project: Project, task: tasks.Json, target_id: uuid.UUID, user_id: uuid.UUID
) -> bool:
    """Whether the split makes ``user_id`` a corrector of the item ``target_id`` of ``task``
    (brought up to date first when it does not)."""
    return await _assigned(db, project, task, target_id, user_id, CORRECTOR)


# --- Listing ----------------------------------------------------------------------------------


class ReaderLoad(ApiModel):
    user_id: uuid.UUID
    items: int
    """Items the split gives the reader (or corrector)."""
    done: int
    """Of those, the items with the reader's submitted annotation (the corrector's submitted
    correction)."""


class TaskSplitOut(ApiModel):
    task: str
    """The task's ID in the current manifest."""
    items: int
    """Items of the task with at least one reader."""
    readers: list[ReaderLoad]
    correctors: list[ReaderLoad]
    """With the split's `correctors`: the items each corrector corrects."""


class Splits(ApiModel):
    items: list[TaskSplitOut]
    """Every task of the current manifest with a split."""


router = APIRouter(prefix="/projects/{project_id}/splits", tags=["annotations"])


async def _loads(
    db: AsyncSession,
    project: Project,
    task: tasks.Json,
    stage: str,
    site_id: uuid.UUID | None = None,
) -> tuple[list[ReaderLoad], set[uuid.UUID]]:
    """Per annotator of ``stage``: the items the split gives them and how many they finished;
    and the items with one. With ``site_id`` (a member limited to a site), that site's items
    only."""
    loads: dict[uuid.UUID, int] = {}
    targets: set[uuid.UUID] = set()
    scope: list[Any] = []
    if site_id is not None:
        model = _MODELS[task["level"]]
        scope.append(
            ItemAssignment.target_id.in_(
                select(model.id).where(model.project_id == project.id, model.site_id == site_id)
            )
        )
    for target, user in await db.execute(
        select(ItemAssignment.target_id, ItemAssignment.user_id).where(
            ItemAssignment.project_id == project.id,
            ItemAssignment.task_id == task["id"],
            ItemAssignment.stage == stage,
            *scope,
        )
    ):
        loads[user] = loads.get(user, 0) + 1
        targets.add(target)
    done_rows = await db.execute(
        select(ItemAssignment.user_id, func.count(func.distinct(Annotation.target_id)))
        .join(
            Annotation,
            (Annotation.project_id == ItemAssignment.project_id)
            & (Annotation.task_id == ItemAssignment.task_id)
            & (Annotation.target_id == ItemAssignment.target_id)
            & (Annotation.author_user_id == ItemAssignment.user_id),
        )
        .where(
            ItemAssignment.project_id == project.id,
            ItemAssignment.task_id == task["id"],
            ItemAssignment.stage == stage,
            Annotation.deleted_at.is_(None),
            Annotation.consensus.is_(None),
            Annotation.dataset.is_(None),
            Annotation.correction.is_(stage == CORRECTOR),
            Annotation.reference.is_(False),
            Annotation.reading == FIRST_READING,
            Annotation.status == AnnotationStatus.SUBMITTED,
            *scope,
        )
        .group_by(ItemAssignment.user_id)
    )
    done = {user: int(count) for user, count in done_rows}
    return [
        ReaderLoad(user_id=user, items=count, done=done.get(user, 0))
        for user, count in sorted(loads.items(), key=lambda kv: str(kv[0]))
    ], targets


@router.get("")
async def list_splits(
    access: Annotated[ProjectAccess, allowed(Permission.PROJECT_READ)], db: Session
) -> Splits:
    """How the current manifest's split tasks share their items among annotators: for a member
    limited to a site, that site's items only (audit SEC-08)."""
    project = access.project
    document = await tasks.manifest(db, project.id, project.manifest_version or 0)
    if await ensure_all(db, project, document):
        await db.commit()
    result: list[TaskSplitOut] = []
    for task in tasks.tasks_of(document).values():
        if split_of(task) is None:
            continue
        scope = access.site_scope
        readers, targets = await _loads(db, project, task, READER, scope)
        correctors = (
            (await _loads(db, project, task, CORRECTOR, scope))[0] if correctors_of(task) else []
        )
        result.append(
            TaskSplitOut(
                task=task["id"], items=len(targets), readers=readers, correctors=correctors
            )
        )
    return Splits(items=result)
