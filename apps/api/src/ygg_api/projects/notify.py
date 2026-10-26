"""Emails about projects, sent from background jobs.

A queued email names its project and membership. The worker sends it only if both still exist
and the membership is not removed (unconfirmed item 7 of the review): a crypto-shred
deletes the project's queued emails, and an invitation revoked, or a project deleted, while the
job waited is not announced. Jobs queued before jobs named them name neither and are sent as before.
"""

import html
import logging
import uuid

import procrastinate
from sqlalchemy import select

from ygg_api import jobs, mail
from ygg_api.auth.models import User
from ygg_api.auth.users import profile_of, terms_accepted_at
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
            "first-visit": "On your first visit you give your name and affiliation and accept the "
            "research-use terms.",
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
            "first-visit": "Alla prima visita indichi nome e affiliazione e accetti le condizioni "
            "d'uso per la ricerca.",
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
    inviter's (``locale``)."""
    if (
        project_id is not None
        and user_id is not None
        and not await _still_invited(project_id, user_id, invitation_id)
    ):
        logger.info("Invitation email dropped: the invitation no longer exists")
        return
    async with jobs.session() as db:
        invitee = await db.scalar(select(User).where(User.email == to))
    chosen = invitee.locale if invitee else None
    # Someone who has not yet given a profile or accepted the terms in force is told what the
    # first visit asks.
    first_visit = invitee is None or profile_of(invitee) is None or not terms_accepted_at(invitee)
    settings = get_settings()
    language = pick(chosen, locale, settings.default_locale)
    texts = TEXTS[language]
    url = settings.web_origins[0]
    title = " ".join(project_title.split())  # No line breaks in headers.
    shown_role = texts.get(f"role.{role}", role)
    invited = texts["invited"].format(title=title, role=shown_role)
    sign_in = texts["sign-in"].format(url=url)
    lines = [sign_in, texts["first-visit"]] if first_visit else [sign_in]
    text = "\n\n".join([invited, *lines, texts["ignore"]]) + "\n"
    linked = texts["sign-in"].format(url=f'<a href="{html.escape(url)}">{html.escape(url)}</a>')
    page = (
        f"<p>{html.escape(invited)}</p>{mail.button(url, texts['button'])}"
        f"<p>{linked}</p>"
        + (f"<p>{html.escape(texts['first-visit'])}</p>" if first_visit else "")
        + f"<p>{html.escape(texts['ignore'])}</p>"
    )
    subject = texts["subject"].format(title=title)
    msg = mail.message(settings, to=to, subject=subject, text=text, html=page, locale=language)
    await mail.send(settings, msg)
    logger.info("Invitation email sent")
