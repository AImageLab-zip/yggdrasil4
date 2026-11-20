"""Maintenance windows: announced downtime for a deploy (architecture §42).

The continuous-deployment workflow schedules a window when `main` changes (`ygg-admin
maintenance schedule`, 30 minutes ahead by default), the web app shows every user a banner from
`GET /v1/instance/maintenance`, a superadmin may start it now, move it or cancel it from the
console, and the deploy script marks it begun and finished (`ygg-admin maintenance begin|finish`).

States: `scheduled` → `in-progress` (begin); `scheduled` or `in-progress` → `done` or `failed`
(finish; failing a scheduled one covers a rehearsal that failed before going live); `scheduled`
→ `cancelled`. At most one window is open (scheduled or in progress): scheduling another is
refused (409 `maintenance-open`) unless the command line replaces the open one, which it may
only while that one is still scheduled. Only a scheduled window moves; a start in the past
becomes now ("start now"), except on the console's `POST`, which refuses it (422
`start-in-past`): a typo in a form must not open a window for everyone at once.

The rules live here once: the console's routes and the command line both call these functions,
which never commit. The reason is for operators (the commit a deploy updates to): users see the
time and the expected duration only.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import AwareDatetime, Field, StringConstraints
from sqlalchemy import ColumnElement, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import __version__, audit
from ygg_api.auth.models import User
from ygg_api.auth.sessions import Superadmin
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.instance.models import MaintenanceState, MaintenanceWindow
from ygg_api.schema import ApiModel

M = MaintenanceState
OPEN = frozenset({M.SCHEDULED, M.IN_PROGRESS})
"""States of the open window, of which there is at most one."""
MAX_DURATION_MINUTES = 240
DEFAULT_LEAD_MINUTES = 30
"""How far ahead the command line schedules a window by default."""
DEFAULT_DURATION_MINUTES = 10
MAX_REASON = 500
LISTED = 20
"""Windows the console lists, newest first."""

Duration = Annotated[int, Field(ge=1, le=MAX_DURATION_MINUTES)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, max_length=MAX_REASON)]
PAST_GRACE = timedelta(minutes=1)
"""How far in the past the console's start may be (the browser's clock against the server's)."""


# --- Rules ------------------------------------------------------------------------------------


def _now() -> datetime:
    return datetime.now(UTC)


def _not_before_now(moment: datetime) -> datetime:
    if moment.tzinfo is None:
        raise ProblemError(422, "invalid-time", "A start time needs a time zone offset.")
    return max(moment, _now())


def _check_duration(minutes: int) -> int:
    if not 1 <= minutes <= MAX_DURATION_MINUTES:
        raise ProblemError(
            422,
            "invalid-duration",
            f"A maintenance window lasts 1 to {MAX_DURATION_MINUTES} minutes.",
        )
    return minutes


def _check_reason(reason: str) -> str:
    reason = reason.strip()
    if len(reason) > MAX_REASON:
        raise ProblemError(422, "invalid-reason", f"A reason has at most {MAX_REASON} characters.")
    return reason


async def open_window(db: AsyncSession) -> MaintenanceWindow | None:
    """The scheduled or in-progress window, if any."""
    found: MaintenanceWindow | None = await db.scalar(
        select(MaintenanceWindow)
        .where(MaintenanceWindow.state.in_(OPEN))
        .order_by(MaintenanceWindow.id.desc())
        .limit(1)
    )
    return found


async def _locked(db: AsyncSession, window_id: uuid.UUID) -> MaintenanceWindow:
    window = await db.scalar(
        select(MaintenanceWindow).where(MaintenanceWindow.id == window_id).with_for_update()
    )
    if window is None:
        raise ProblemError(404, "not-found", "No such maintenance window.")
    return window


def _refuse(window: MaintenanceWindow, verb: str) -> ProblemError:
    return ProblemError(
        409, "status-transition", f"A {window.state.value} maintenance window cannot be {verb}."
    )


async def get(db: AsyncSession, window_id: uuid.UUID) -> MaintenanceWindow:
    window = await db.get(MaintenanceWindow, window_id)
    if window is None:
        raise ProblemError(404, "not-found", "No such maintenance window.")
    return window


async def schedule(
    db: AsyncSession,
    *,
    starts_at: datetime,
    duration_minutes: int,
    reason: str = "",
    actor_id: uuid.UUID | None,
    replace: bool = False,
) -> MaintenanceWindow:
    """Schedule a window (a start in the past starts now). With ``replace`` (the command line
    only), an open window that is still scheduled is cancelled first; one in progress never is.
    """
    # Serializes schedulers, so two cannot both find no open window and add one each.
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('ygg.maintenance', 0))"))
    current = await open_window(db)
    if current is not None:
        if not replace or current.state is not M.SCHEDULED:
            raise ProblemError(
                409,
                "maintenance-open",
                f"Maintenance window {current.id} is {current.state.value}; reschedule or "
                "cancel it first.",
            )
        await cancel(db, current.id, actor_id=actor_id)
    window = MaintenanceWindow(
        id=uuid.uuid7(),
        starts_at=_not_before_now(starts_at),
        duration_minutes=_check_duration(duration_minutes),
        state=M.SCHEDULED,
        reason=_check_reason(reason),
        created_by=actor_id,
    )
    db.add(window)
    await db.flush()
    await audit.append(
        db,
        audit.AuditAction.MAINTENANCE_SCHEDULED,
        actor_id=actor_id,
        object_id=window.id,
        instance=True,
    )
    return window


async def reschedule(
    db: AsyncSession,
    window_id: uuid.UUID,
    *,
    starts_at: datetime | None = None,
    duration_minutes: int | None = None,
    actor_id: uuid.UUID | None,
) -> MaintenanceWindow:
    """Move a scheduled window or change its duration; a start in the past starts it now."""
    window = await _locked(db, window_id)
    if window.state is not M.SCHEDULED:
        raise _refuse(window, "rescheduled")
    if starts_at is not None:
        window.starts_at = _not_before_now(starts_at)
    if duration_minutes is not None:
        window.duration_minutes = _check_duration(duration_minutes)
    await audit.append(
        db,
        audit.AuditAction.MAINTENANCE_RESCHEDULED,
        actor_id=actor_id,
        object_id=window.id,
        instance=True,
    )
    await db.flush()
    return window


async def cancel(
    db: AsyncSession, window_id: uuid.UUID, *, actor_id: uuid.UUID | None
) -> MaintenanceWindow:
    """Cancel a scheduled window."""
    window = await _locked(db, window_id)
    if window.state is not M.SCHEDULED:
        raise _refuse(window, "cancelled")
    window.state = M.CANCELLED
    window.ended_at = _now()
    await audit.append(
        db,
        audit.AuditAction.MAINTENANCE_CANCELLED,
        actor_id=actor_id,
        object_id=window.id,
        instance=True,
    )
    await db.flush()
    return window


async def begin(db: AsyncSession, window_id: uuid.UUID) -> MaintenanceWindow:
    """Mark a scheduled window in progress (the deploy took the instance down). Not audited:
    the deploy script, not a person, reports it, and the window's row keeps the time."""
    window = await _locked(db, window_id)
    if window.state is not M.SCHEDULED:
        raise _refuse(window, "begun")
    window.state = M.IN_PROGRESS
    window.began_at = _now()
    await db.flush()
    return window


async def finish(
    db: AsyncSession, window_id: uuid.UUID, *, failed: bool = False
) -> MaintenanceWindow:
    """End an open window, done or failed (as `begin`, not audited)."""
    window = await _locked(db, window_id)
    if window.state not in OPEN:
        raise _refuse(window, "finished")
    window.state = M.FAILED if failed else M.DONE
    window.ended_at = _now()
    await db.flush()
    return window


# --- Bodies -----------------------------------------------------------------------------------


class MaintenanceRecord(ApiModel):
    """A maintenance window as operators see it (the command line prints this)."""

    id: uuid.UUID
    starts_at: datetime
    duration_minutes: int
    state: MaintenanceState
    reason: str
    """For operators only; never shown to users."""
    began_at: datetime | None
    ended_at: datetime | None

    @classmethod
    def of(cls, window: MaintenanceWindow) -> MaintenanceRecord:
        return cls(
            id=window.id,
            starts_at=window.starts_at,
            duration_minutes=window.duration_minutes,
            state=window.state,
            reason=window.reason,
            began_at=window.began_at,
            ended_at=window.ended_at,
        )


class AdminMaintenanceWindow(MaintenanceRecord):
    created_at: datetime
    created_by: uuid.UUID | None
    """The superadmin who scheduled it; null when the command line (a deploy) did."""
    created_by_email: str | None


class MaintenanceWindows(ApiModel):
    open: AdminMaintenanceWindow | None
    """The scheduled or in-progress window, if any."""
    windows: list[AdminMaintenanceWindow]
    """The latest windows, newest first."""


class MaintenanceNotice(ApiModel):
    """The open window, as every user sees it."""

    id: uuid.UUID
    starts_at: datetime
    duration_minutes: int
    """The expected length, an estimate."""
    state: Literal["scheduled", "in-progress"]


class MaintenanceStatus(ApiModel):
    window: MaintenanceNotice | None
    """The scheduled or in-progress maintenance window, if any."""
    version: str
    """The API's version: a web app loaded under another version offers to reload."""


class ScheduleMaintenance(ApiModel):
    starts_at: AwareDatetime
    """Not in the past (a minute of clock skew is allowed): Start now begins a window at once."""
    duration_minutes: Duration
    reason: Reason = ""
    """For operators (what the maintenance is for); never shown to users."""


class RescheduleMaintenance(ApiModel):
    """Members present are changed."""

    starts_at: AwareDatetime | None = None
    """A time in the past starts the window now."""
    duration_minutes: Duration | None = None


# --- Routes -----------------------------------------------------------------------------------

public_router = APIRouter(prefix="/instance", tags=["requests"])
router = APIRouter(prefix="/admin/maintenance", tags=["admin"])


@public_router.get("/maintenance")
async def maintenance_status(db: Session) -> MaintenanceStatus:
    """The scheduled or in-progress maintenance window, and the API's version (no sign-in).

    The web app polls it to show a banner before and during maintenance, and to offer a reload
    once the version changes."""
    window = await open_window(db)
    notice = (
        MaintenanceNotice(
            id=window.id,
            starts_at=window.starts_at,
            duration_minutes=window.duration_minutes,
            state="in-progress" if window.state is M.IN_PROGRESS else "scheduled",
        )
        if window is not None
        else None
    )
    return MaintenanceStatus(window=notice, version=__version__)


async def _admin_window(db: AsyncSession, window_id: uuid.UUID) -> AdminMaintenanceWindow:
    rows = await _admin_windows(db, MaintenanceWindow.id == window_id)
    return rows[0]


async def _admin_windows(
    db: AsyncSession, *where: ColumnElement[bool], limit: int | None = None
) -> list[AdminMaintenanceWindow]:
    query = (
        select(MaintenanceWindow, User.email)
        .outerjoin(User, User.id == MaintenanceWindow.created_by)
        .where(*where)
        .order_by(MaintenanceWindow.id.desc())
        .limit(limit)
    )
    return [
        AdminMaintenanceWindow(
            **MaintenanceRecord.of(window).model_dump(),
            created_at=window.created_at,
            created_by=window.created_by,
            created_by_email=email,
        )
        for window, email in await db.execute(query)
    ]


@router.get("")
async def list_maintenance(auth: Superadmin, db: Session) -> MaintenanceWindows:
    """The open maintenance window and the latest ones, with their reasons."""
    del auth
    current = await _admin_windows(db, MaintenanceWindow.state.in_(OPEN), limit=1)
    return MaintenanceWindows(
        open=current[0] if current else None,
        windows=await _admin_windows(db, limit=LISTED),
    )


@router.post("", status_code=201)
async def schedule_maintenance(
    body: ScheduleMaintenance, auth: Superadmin, db: Session
) -> AdminMaintenanceWindow:
    """Schedule a maintenance window; refused (409 `maintenance-open`) while one is open.
    Audited `maintenance.scheduled`. A start in the past is refused (422 `start-in-past`): the
    console starts a window at once only through Start now; past-means-now stays the command
    line's and `PATCH`'s (architecture §42)."""
    if body.starts_at < _now() - PAST_GRACE:
        raise ProblemError(
            422, "start-in-past", "The start is in the past; use Start now to begin at once."
        )
    window = await schedule(
        db,
        starts_at=body.starts_at,
        duration_minutes=body.duration_minutes,
        reason=body.reason,
        actor_id=auth.user.id,
    )
    await db.commit()
    return await _admin_window(db, window.id)


@router.patch("/{window_id}")
async def reschedule_maintenance(
    window_id: uuid.UUID, body: RescheduleMaintenance, auth: Superadmin, db: Session
) -> AdminMaintenanceWindow:
    """Move a scheduled window or change its duration; a start in the past starts it now.
    Audited `maintenance.rescheduled`."""
    await reschedule(
        db,
        window_id,
        starts_at=body.starts_at,
        duration_minutes=body.duration_minutes,
        actor_id=auth.user.id,
    )
    await db.commit()
    return await _admin_window(db, window_id)


@router.post("/{window_id}/cancel")
async def cancel_maintenance(
    window_id: uuid.UUID, auth: Superadmin, db: Session
) -> AdminMaintenanceWindow:
    """Cancel a scheduled window. Audited `maintenance.cancelled`."""
    await cancel(db, window_id, actor_id=auth.user.id)
    await db.commit()
    return await _admin_window(db, window_id)
