"""The email that tells a person their keys were replaced (WP-108).

When an account's identity is replaced (the person started over, or an operator reset it), the
account's address gets this notice, as its other sessions do (``Me.keys_replaced_at``): with the
email code the only factor of sign-in, someone who took over the mailbox could start over, and
the person should tell their project admins, who confirm new keys only after comparing a safety
code with them (specs/ygg1 §14.3, §14.4).
"""

import html
import logging
import uuid
from datetime import datetime

import procrastinate
from sqlalchemy import select

from ygg_api import jobs, mail
from ygg_api.auth.models import User
from ygg_api.settings import get_settings

KEYS_NOTICE_TASK = "auth.send_keys_notice"
SUBJECT = "Your Yggdrasil keys were replaced"

logger = logging.getLogger(__name__)


@jobs.app.task(name=KEYS_NOTICE_TASK, retry=procrastinate.RetryStrategy(max_attempts=4, wait=15))
async def send_keys_notice(user_id: str, replaced_at: str, started_over: bool) -> None:
    """Email the account that its keys were replaced at ``replaced_at`` (ISO 8601, UTC)."""
    async with jobs.session() as db:
        to = await db.scalar(select(User.email).where(User.id == uuid.UUID(user_id)))
    if to is None:
        logger.info("Keys notice dropped: the account no longer exists")
        return
    settings = get_settings()
    when = datetime.fromisoformat(replaced_at).strftime("%d %B %Y at %H:%M UTC")
    how = (
        "someone signed in to your account chose to start over with new keys"
        if started_over
        else "an operator reset your account's keys"
    )
    url = f"{settings.web_origins[0]}/security"
    text = (
        f"Your keys were replaced on {when}: {how}.\n\n"
        "If this was you, nothing else is needed: your project admins share each project's key "
        "with your new keys once they have compared a safety code with you.\n\n"
        "If this was not you, tell your project admins at once and do not confirm a safety code "
        "you did not see yourself. Then check your account's signed-in devices: "
        f"{url}\n"
    )
    page = (
        f"<p>Your keys were replaced on {html.escape(when)}: {html.escape(how)}.</p>"
        "<p>If this was you, nothing else is needed: your project admins share each project's "
        "key with your new keys once they have compared a safety code with you.</p>"
        "<p>If this was not you, tell your project admins at once and do not confirm a safety "
        "code you did not see yourself. Then check your account's signed-in devices: "
        f'<a href="{html.escape(url)}">{html.escape(url)}</a></p>'
    )
    await mail.send(settings, mail.message(settings, to=to, subject=SUBJECT, text=text, html=page))
    logger.info("Keys notice sent")
