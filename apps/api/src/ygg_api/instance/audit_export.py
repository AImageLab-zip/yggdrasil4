"""Audit chains for superadmins: the instance chain and a project's chain in pages (oldest or
newest first), and exports of any chain with its head (spec §13, architecture §7).

Truncating the tail of a chain is undetectable from the chain alone. An export therefore names
the heads (last `seq` and `hash`) of the exported chain and of the instance chain as of one
snapshot; whoever keeps the file can later check that a newer export still contains those
events unchanged. The server also recomputes every hash while it streams and reports the result
in the last line.

Superadmins see no ciphertext: events leave without their encrypted reason (`hasReason` says
one exists). Events with a reason can thus be linked (`prevHash` → `hash`) but not recomputed
from the export; members recompute them from `GET /v1/projects/{id}/audit`, which carries the
reasons. A deleted project's chain stays exportable by its ID.

**Export format** (`application/x-ndjson`, one JSON object per line):

1. ``{"type": "header", "format": "ygg-audit-export", "version": 1, "chain": "instance" |
   "<project ID>", "exportedAt", "heads": {"instance": Head | null, "<project ID>": Head |
   null}}`` with ``Head = {"seq", "hash", "occurredAt"}``;
2. one ``{"type": "event", …}`` line per event up to the head, oldest first (the members of
   `ChainEventOut`);
3. ``{"type": "end", "events": n, "verified": bool, "brokenAt": seq | null}``.
"""

import json
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import AwareDatetime, StringConstraints
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ygg_api.audit import (
    GENESIS_HASH,
    AfterSeq,
    AuditEvent,
    BeforeSeq,
    Limit,
    Order,
    event_hash,
    in_chain,
)
from ygg_api.auth.sessions import Superadmin
from ygg_api.db import Session
from ygg_api.schema import ApiModel, Base64Bytes

FORMAT = "ygg-audit-export"
VERSION = 1
NDJSON = "application/x-ndjson"

projects_router = APIRouter(prefix="/admin/projects", tags=["admin"])
router = APIRouter(prefix="/admin/audit", tags=["admin"])


class ChainEventOut(ApiModel):
    """An audit event without its encrypted reason."""

    id: uuid.UUID
    seq: int
    actor_id: uuid.UUID | None
    action: str
    object_id: uuid.UUID | None
    occurred_at: datetime
    has_reason: bool
    """The event carries an encrypted reason, which superadmins do not receive."""
    note: str | None = None
    """Plaintext a superadmin wrote, such as the reason for a status change (hashed)."""
    prev_hash: Base64Bytes
    hash: Base64Bytes

    @classmethod
    def of(cls, event: AuditEvent) -> ChainEventOut:
        return cls(
            id=event.id,
            seq=event.seq,
            actor_id=event.actor_id,
            action=event.action,
            object_id=event.object_id,
            occurred_at=event.occurred_at,
            has_reason=event.reason is not None,
            note=event.note,
            prev_hash=event.prev_hash,
            hash=event.hash,
        )


ActionName = Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]+\.[a-z0-9-]+$", max_length=64)]


class ChainFilters:
    """What a page of a chain may be narrowed to; absent ones narrow nothing. Cursors (`after`,
    `before`) still count in `seq`, so a filtered chain pages as an unfiltered one."""

    def __init__(
        self,
        action: Annotated[
            list[ActionName] | None,
            Query(
                description="Only these actions (repeat the parameter for several): the "
                "`AuditAction` values and a status change's `project.<status>`."
            ),
        ] = None,
        actor: Annotated[uuid.UUID | None, Query(description="Only this actor's events.")] = None,
        object: Annotated[
            uuid.UUID | None, Query(description="Only events about this object.")
        ] = None,
        since: Annotated[
            AwareDatetime | None, Query(description="Only events at or after this time.")
        ] = None,
        until: Annotated[
            AwareDatetime | None, Query(description="Only events before this time.")
        ] = None,
    ) -> None:
        self.action = action
        self.actor = actor
        self.object = object
        self.since = since
        self.until = until

    def where(self) -> list[Any]:
        clauses: list[Any] = []
        if self.action:
            clauses.append(AuditEvent.action.in_(self.action))
        if self.actor is not None:
            clauses.append(AuditEvent.actor_id == self.actor)
        if self.object is not None:
            clauses.append(AuditEvent.object_id == self.object)
        if self.since is not None:
            clauses.append(AuditEvent.occurred_at >= self.since)
        if self.until is not None:
            clauses.append(AuditEvent.occurred_at < self.until)
        return clauses


Filters = Annotated[ChainFilters, Depends()]


async def chain_page(
    db: AsyncSession,
    project_id: uuid.UUID | None,
    *,
    order: Literal["asc", "desc"],
    after: int,
    before: int | None,
    limit: int,
    filters: ChainFilters | None = None,
) -> list[ChainEventOut]:
    """A page of a chain: ascending after `after`, or descending before `before` (from the
    head when absent), narrowed by `filters`."""
    query = select(AuditEvent).where(in_chain(project_id))
    if filters is not None:
        query = query.where(*filters.where())
    if order == "asc":
        query = query.where(AuditEvent.seq > after).order_by(AuditEvent.seq)
    else:
        if before is not None:
            query = query.where(AuditEvent.seq < before)
        query = query.order_by(AuditEvent.seq.desc())
    events = await db.scalars(query.limit(limit))
    return [ChainEventOut.of(event) for event in events]


@router.get("")
async def list_instance_chain(
    _: Superadmin,
    db: Session,
    filters: Filters,
    order: Order = "asc",
    after: AfterSeq = 0,
    before: BeforeSeq = None,
    limit: Limit = 100,
) -> list[ChainEventOut]:
    """The instance chain without encrypted reasons: superadmin actions, project creation and
    deletion, project requests and user changes; optionally only some actions, one actor, one
    object or a time range."""
    return await chain_page(
        db, None, order=order, after=after, before=before, limit=limit, filters=filters
    )


@projects_router.get("/{project_id}/audit")
async def list_project_chain(
    project_id: uuid.UUID,
    _: Superadmin,
    db: Session,
    filters: Filters,
    order: Order = "asc",
    after: AfterSeq = 0,
    before: BeforeSeq = None,
    limit: Limit = 100,
) -> list[ChainEventOut]:
    """A project's audit chain without encrypted reasons; also for a deleted project. Filters as
    the instance chain's."""
    return await chain_page(
        db, project_id, order=order, after=after, before=before, limit=limit, filters=filters
    )


class ChainHead(ApiModel):
    seq: int
    hash: Base64Bytes
    occurred_at: datetime


async def _head(db: AsyncSession, project_id: uuid.UUID | None) -> ChainHead | None:
    last = await db.scalar(
        select(AuditEvent).where(in_chain(project_id)).order_by(AuditEvent.seq.desc()).limit(1)
    )
    if last is None:
        return None
    return ChainHead(seq=last.seq, hash=last.hash, occurred_at=last.occurred_at)


def _line(value: dict[str, Any]) -> bytes:
    return json.dumps(value, separators=(",", ":")).encode() + b"\n"


async def _export(
    sessionmaker: async_sessionmaker[AsyncSession], project_id: uuid.UUID | None
) -> AsyncIterator[bytes]:
    chain = "instance" if project_id is None else str(project_id)
    async with sessionmaker() as db:
        # One snapshot for the heads and the events.
        await db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"))
        heads: dict[str, Any] = {}
        for name, chain_id in (("instance", None), (chain, project_id)):
            head = await _head(db, chain_id)
            heads[name] = head.model_dump(mode="json") if head else None
        yield _line(
            {
                "type": "header",
                "format": FORMAT,
                "version": VERSION,
                "chain": chain,
                "exportedAt": datetime.now(UTC).isoformat(),
                "heads": heads,
            }
        )
        events = await db.stream_scalars(
            select(AuditEvent)
            .where(in_chain(project_id))
            .order_by(AuditEvent.seq)
            .execution_options(yield_per=1000)
        )
        previous, count, broken_at = GENESIS_HASH, 0, None
        async for event in events:
            count += 1
            if broken_at is None and (
                event.seq != count or event.prev_hash != previous or event.hash != event_hash(event)
            ):
                broken_at = count
            previous = event.hash
            yield _line({"type": "event", **ChainEventOut.of(event).model_dump(mode="json")})
        yield _line(
            {"type": "end", "events": count, "verified": broken_at is None, "brokenAt": broken_at}
        )


@router.get(
    "/export",
    response_class=StreamingResponse,
    responses={
        200: {
            "description": "The chain as NDJSON: a header with the heads, the events, an end line.",
            "content": {NDJSON: {"schema": {"type": "string"}}},
        }
    },
)
async def export_chain(
    request: Request,
    _: Superadmin,
    project: Annotated[
        uuid.UUID | None,
        Query(description="The project whose chain to export; the instance chain if absent."),
    ] = None,
) -> StreamingResponse:
    """Export the instance chain or a project's chain with their heads, verified as it
    streams."""
    chain = "instance" if project is None else str(project)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    return StreamingResponse(
        _export(request.app.state.sessionmaker, project),
        media_type=NDJSON,
        headers={"Content-Disposition": f'attachment; filename="audit-{chain}-{stamp}.ndjson"'},
    )
