"""Superadmins' notices of new project requests (spec §13, WP-75).

A verified request (``POST /v1/project-requests``) queues one job, ``instance.notify_request``,
whatever the number of superadmins, so the public route does the same work every time. The job
queues one email per active superadmin who has not opted out (``users.request_notices``), and
each email job checks again, when it sends, that the request still exists and that its
recipient is still an active superadmin who wants notices.

The console's unread count is per superadmin: the requests still `pending` that arrived after
they last opened the inbox (``users.requests_seen_at``, set by ``POST …/seen``).

Notices carry the request's plaintext metadata (spec §4: title, requester, institution), never
patient data, and link to the request in the console.
"""

import html
import logging
import uuid

import procrastinate
from fastapi import APIRouter, Response
from sqlalchemy import ColumnElement, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import jobs, mail
from ygg_api.auth.models import User, UserStatus
from ygg_api.auth.sessions import Superadmin
from ygg_api.db import Session
from ygg_api.instance.models import ProjectRequest, RequestStatus
from ygg_api.schema import ApiModel
from ygg_api.settings import get_settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin", tags=["admin"])

NOTIFY_TASK = "instance.notify_request"
SEND_TASK = "instance.send_request_notice"


# --- Jobs -------------------------------------------------------------------------------------


def _recipients() -> list[ColumnElement[bool]]:
    return [
        User.is_superadmin.is_(True),
        User.status == UserStatus.ACTIVE,
        User.request_notices.is_(True),
    ]


@jobs.app.task(name=NOTIFY_TASK, retry=procrastinate.RetryStrategy(max_attempts=4, wait=15))
async def notify_request(request_id: str) -> None:
    """Queue one notice per superadmin who wants them, for the request ``request_id``."""
    async with jobs.session() as db:
        if await db.get(ProjectRequest, uuid.UUID(request_id)) is None:
            logger.info("Request notices dropped: the request no longer exists")
            return
        recipients = list(await db.scalars(select(User.id).where(*_recipients())))
        for user_id in recipients:
            await jobs.defer(db, send_request_notice, user_id=str(user_id), request_id=request_id)
        await db.commit()
    logger.info("Request notices queued", extra={"recipients": len(recipients)})


@jobs.app.task(name=SEND_TASK, retry=procrastinate.RetryStrategy(max_attempts=4, wait=15))
async def send_request_notice(user_id: str, request_id: str) -> None:
    """Email one superadmin about a new request, unless the request is gone or they no longer
    want notices (opted out, suspended or no longer a superadmin)."""
    async with jobs.session() as db:
        row = await db.get(ProjectRequest, uuid.UUID(request_id))
        to = await db.scalar(
            select(User.email).where(User.id == uuid.UUID(user_id), *_recipients())
        )
    if row is None or to is None:
        logger.info("Request notice dropped: the request or the recipient's opt-in is gone")
        return
    settings = get_settings()
    url = f"{settings.web_origins[0]}/admin/requests/{row.id}"
    title = " ".join(row.project_title.split())  # No line breaks in headers.
    who = f"{row.requester_name} ({row.institution}, {row.email})"
    text = (
        f"A new project request arrived: “{title}”, from {who}.\n\n"
        f"Open it in the console: {url}\n\n"
        "You get these emails as a superadmin of this instance. Turn them off on the console's "
        "Requests page.\n"
    )
    page = (
        f"<p>A new project request arrived: <strong>{html.escape(title)}</strong>, from "
        f"{html.escape(who)}.</p>"
        f'<p>Open it in the console: <a href="{html.escape(url)}">{html.escape(url)}</a></p>'
        "<p>You get these emails as a superadmin of this instance. Turn them off on the "
        "console's Requests page.</p>"
    )
    subject = f"New project request: {title}"
    await mail.send(settings, mail.message(settings, to=to, subject=subject, text=text, html=page))
    logger.info("Request notice sent")


# --- Routes -----------------------------------------------------------------------------------


class ConsoleSettings(ApiModel):
    """The signed-in superadmin's own console settings and counts."""

    request_notices: bool
    """Emailed when a verified project request arrives."""
    unread_requests: int
    """Pending requests that arrived after this superadmin last opened the inbox."""


class ConsoleSettingsChange(ApiModel):
    request_notices: bool | None = None
    """Turn the emails about new project requests on or off for this account."""


async def _settings(db: AsyncSession, user_id: uuid.UUID) -> ConsoleSettings:
    notices, seen = (
        await db.execute(
            select(User.request_notices, User.requests_seen_at).where(User.id == user_id)
        )
    ).one()
    unread = select(func.count()).where(ProjectRequest.status == RequestStatus.PENDING)
    if seen is not None:
        unread = unread.where(ProjectRequest.created_at > seen)
    return ConsoleSettings(request_notices=notices, unread_requests=await db.scalar(unread) or 0)


@router.get("/me")
async def get_console_settings(auth: Superadmin, db: Session) -> ConsoleSettings:
    """Whether the caller gets request notices, and how many requests they have not seen."""
    return await _settings(db, auth.user.id)


@router.patch("/me")
async def change_console_settings(
    body: ConsoleSettingsChange, auth: Superadmin, db: Session
) -> ConsoleSettings:
    """Change the caller's own console settings (an account setting: not audited)."""
    if body.request_notices is not None:
        await db.execute(
            update(User).where(User.id == auth.user.id).values(request_notices=body.request_notices)
        )
        await db.commit()
    return await _settings(db, auth.user.id)


@router.post("/project-requests/seen", status_code=204, response_class=Response)
async def mark_requests_seen(auth: Superadmin, db: Session) -> Response:
    """The caller opened the inbox: requests received until now are no longer unread for them."""
    await db.execute(
        update(User).where(User.id == auth.user.id).values(requests_seen_at=func.now())
    )
    await db.commit()
    return Response(status_code=204)
