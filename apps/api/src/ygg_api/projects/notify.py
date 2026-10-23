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
from ygg_api.auth.models import User
from ygg_api.i18n import catalog, pick
from ygg_api.projects.models import Membership, MembershipState
from ygg_api.settings import get_settings

INVITATION_TASK = "projects.send_invitation_email"

logger = logging.getLogger(__name__)

TEXTS = catalog(
    "invitation",
    {
        "en": {
            "subject": "Invitation to {title}",
            "invited": "You have been invited to the Yggdrasil project “{title}” as {role}.",
            "sign-in": "Sign in at {url} with this email address. Once your keys are set up, a "
            "project admin shares the project key with you.",
            "ignore": "If you did not expect this, ignore this email.",
            "button": "Sign in",
            "role.admin": "admin",
            "role.annotator": "annotator",
            "role.viewer": "viewer",
        },
        "it": {
            "subject": "Invito a {title}",
            "invited": "Sei stato invitato al progetto Yggdrasil “{title}” come {role}.",
            "sign-in": "Accedi su {url} con questo indirizzo email. Quando le tue chiavi saranno "
            "configurate, un amministratore del progetto condividerà con te la chiave del "
            "progetto.",
            "ignore": "Se non te lo aspettavi, ignora questa email.",
            "button": "Accedi",
            "role.admin": "amministratore",
            "role.annotator": "annotatore",
            "role.viewer": "osservatore",
        },
    },
)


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
    locale: str | None = None,
) -> None:
    """Tell someone they were made a member of a project (invited, or named its first admin),
    unless the project or the invitation is gone by now. In the invitee's language, else the
    inviter's (``locale``; WP-80)."""
    if (
        project_id is not None
        and user_id is not None
        and not await _still_invited(project_id, user_id, invitation_id)
    ):
        logger.info("Invitation email dropped: the invitation no longer exists")
        return
    async with jobs.session() as db:
        chosen = await db.scalar(select(User.locale).where(User.email == to))
    settings = get_settings()
    language = pick(chosen, locale, settings.default_locale)
    texts = TEXTS[language]
    url = settings.web_origins[0]
    title = " ".join(project_title.split())  # No line breaks in headers.
    shown_role = texts.get(f"role.{role}", role)
    invited = texts["invited"].format(title=title, role=shown_role)
    sign_in = texts["sign-in"].format(url=url)
    text = f"{invited}\n\n{sign_in}\n\n{texts['ignore']}\n"
    linked = texts["sign-in"].format(url=f'<a href="{html.escape(url)}">{html.escape(url)}</a>')
    page = (
        f"<p>{html.escape(invited)}</p>{mail.button(url, texts['button'])}"
        f"<p>{linked}</p><p>{html.escape(texts['ignore'])}</p>"
    )
    subject = texts["subject"].format(title=title)
    msg = mail.message(settings, to=to, subject=subject, text=text, html=page, locale=language)
    await mail.send(settings, msg)
    logger.info("Invitation email sent")
