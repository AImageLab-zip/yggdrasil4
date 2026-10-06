"""Emails about projects, sent from background jobs.

A queued email names its project and membership. The worker sends it only if both still exist
and the membership is not removed (WP-40, unconfirmed item 7 of the review): a crypto-shred
deletes the project's queued emails, and an invitation revoked, or a project deleted, while the
job waited is not announced. Jobs queued before WP-40 name neither and are sent as before.
"""

import html
import logging
import uuid

import procrastinate
from sqlalchemy import select

from ygg_api import jobs, mail
from ygg_api.projects.models import Membership, MembershipState
from ygg_api.settings import get_settings

INVITATION_TASK = "projects.send_invitation_email"

logger = logging.getLogger(__name__)


async def _still_invited(project_id: str, user_id: str, invitation_id: str | None) -> bool:
    """Whether the membership the email announces still exists, for the same invitation."""
    async with jobs.session() as db:
        membership = await db.scalar(
            select(Membership).where(
                Membership.project_id == uuid.UUID(project_id),
                Membership.user_id == uuid.UUID(user_id),
                Membership.state != MembershipState.REMOVED,
            )
        )
    if membership is None:
        return False
    return invitation_id is None or str(membership.invitation_id) == invitation_id


@jobs.app.task(
    name=INVITATION_TASK,
    retry=procrastinate.RetryStrategy(max_attempts=4, wait=15),
)
async def send_invitation_email(
    to: str,
    project_title: str,
    role: str,
    project_id: str | None = None,
    user_id: str | None = None,
    invitation_id: str | None = None,
) -> None:
    """Tell someone they were made a member of a project (invited, or named its first admin),
    unless the project or the invitation is gone by now."""
    if (
        project_id is not None
        and user_id is not None
        and not await _still_invited(project_id, user_id, invitation_id)
    ):
        logger.info("Invitation email dropped: the invitation no longer exists")
        return
    settings = get_settings()
    url = settings.web_origins[0]
    text = (
        f"You have been invited to the Yggdrasil project “{project_title}” as {role}.\n\n"
        f"Sign in at {url} with this email address. Once your keys are set up, a project admin "
        "shares the project key with you.\n\n"
        "If you did not expect this, ignore this email.\n"
    )
    page = (
        f"<p>You have been invited to the Yggdrasil project "
        f"<strong>{html.escape(project_title)}</strong> as {html.escape(role)}.</p>"
        f'<p>Sign in at <a href="{html.escape(url)}">{html.escape(url)}</a> with this email '
        "address. Once your keys are set up, a project admin shares the project key with you.</p>"
        "<p>If you did not expect this, ignore this email.</p>"
    )
    subject = "Invitation to " + " ".join(project_title.split())  # No line breaks in headers.
    await mail.send(settings, mail.message(settings, to=to, subject=subject, text=text, html=page))
    logger.info("Invitation email sent")
