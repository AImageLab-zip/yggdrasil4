"""Emails about projects, sent from background jobs."""

import html
import logging

import procrastinate

from ygg_api import jobs, mail
from ygg_api.settings import get_settings

logger = logging.getLogger(__name__)


@jobs.app.task(
    name="projects.send_invitation_email",
    retry=procrastinate.RetryStrategy(max_attempts=4, wait=15),
)
async def send_invitation_email(to: str, project_title: str, role: str) -> None:
    """Tell someone they were made a member of a project (invited, or named its first admin)."""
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
