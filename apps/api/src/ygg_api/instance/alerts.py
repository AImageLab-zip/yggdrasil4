"""Emails to every superadmin about the console: an account made superadmin, and new feedback.

The request queues one job, ``instance.alert_superadmins``, in its own transaction; the job
queues one email per active superadmin, and each email job checks again, when it sends, that its
recipient is still an active superadmin and that what it is about still exists. Unlike request
notices, a new operator concerns every operator: that email has no opt-out. A superadmin may
turn off the feedback email for their own account (``users.feedback_notices``, on by default,
changed on the console's Feedback page), checked both when the emails are queued and when one is
sent.

They carry plaintext instance metadata only (spec §4): an account's email, the feedback's kind
and the start of its text, and link to the console.
"""

import html
import logging
import uuid
from typing import Literal

import procrastinate
from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import jobs, mail
from ygg_api.auth.models import User, UserStatus
from ygg_api.i18n import catalog, pick
from ygg_api.instance.models import Feedback
from ygg_api.settings import get_settings

logger = logging.getLogger(__name__)

Kind = Literal["superadmin", "feedback"]

ALERT_TASK = "instance.alert_superadmins"
SEND_TASK = "instance.send_superadmin_alert"
EXCERPT = 300
"""Characters of the feedback's text an email quotes."""

TEXTS = catalog(
    "superadmin-alerts",
    {
        "en": {
            "superadmin.subject": "New superadmin: {email}",
            "superadmin.body": "{actor} made {email} a superadmin of this instance.",
            "superadmin.unknown": "A superadmin",
            "superadmin.why": "Every superadmin gets this email. If you did not expect it, "
            "check the account in the console.",
            "superadmin.button": "Open the account",
            "feedback.subject": "New feedback: {kind}",
            "feedback.body": "{who} sent feedback ({kind}):",
            "feedback.button": "Open the feedback",
            "feedback.why": "You get this email as a superadmin of this instance. Turn it off on "
            "the console's Feedback page.",
            "kind.idea": "idea",
            "kind.problem": "problem",
            "kind.question": "question",
            "open": "Open it in the console:",
        },
        "it": {
            "superadmin.subject": "Nuovo superamministratore: {email}",
            "superadmin.body": "{actor} ha reso {email} superamministratore di questa istanza.",
            "superadmin.unknown": "Un superamministratore",
            "superadmin.why": "Ogni superamministratore riceve questa email. Se non te "
            "l'aspettavi, controlla l'account nella console.",
            "superadmin.button": "Apri l'account",
            "feedback.subject": "Nuovo feedback: {kind}",
            "feedback.body": "{who} ha inviato un feedback ({kind}):",
            "feedback.button": "Apri il feedback",
            "feedback.why": "Ricevi questa email come superamministratore di questa istanza. "
            "Disattivala nella pagina Feedback della console.",
            "kind.idea": "idea",
            "kind.problem": "problema",
            "kind.question": "domanda",
            "open": "Aprilo nella console:",
        },
    },
)


async def alert(
    db: AsyncSession, kind: Kind, object_id: uuid.UUID, actor_id: uuid.UUID | None = None
) -> None:
    """Queue the superadmins' emails about ``object_id`` (the new superadmin's account, or the
    feedback) in the caller's transaction."""
    await jobs.defer(
        db,
        alert_superadmins,
        kind=kind,
        object_id=str(object_id),
        actor_id=str(actor_id) if actor_id else None,
    )


def _active_superadmin(user_id: uuid.UUID) -> list[ColumnElement[bool]]:
    return [User.id == user_id, User.is_superadmin.is_(True), User.status == UserStatus.ACTIVE]


def _wants(kind: str) -> list[ColumnElement[bool]]:
    """The recipient's own opt-out, for the kinds that have one."""
    return [User.feedback_notices.is_(True)] if kind == "feedback" else []


@jobs.app.task(name=ALERT_TASK, retry=procrastinate.RetryStrategy(max_attempts=4, wait=15))
async def alert_superadmins(kind: str, object_id: str, actor_id: str | None = None) -> None:
    """Queue one email per active superadmin."""
    async with jobs.session() as db:
        recipients = list(
            await db.scalars(
                select(User.id).where(
                    User.is_superadmin.is_(True), User.status == UserStatus.ACTIVE, *_wants(kind)
                )
            )
        )
        for user_id in recipients:
            await jobs.defer(
                db,
                send_superadmin_alert,
                user_id=str(user_id),
                kind=kind,
                object_id=object_id,
                actor_id=actor_id,
            )
        await db.commit()
    logger.info("Superadmin alerts queued", extra={"recipients": len(recipients)})


@jobs.app.task(name=SEND_TASK, retry=procrastinate.RetryStrategy(max_attempts=4, wait=15))
async def send_superadmin_alert(
    user_id: str, kind: str, object_id: str, actor_id: str | None = None
) -> None:
    """Email one superadmin, unless they no longer are one or the object is gone."""
    settings = get_settings()
    origin = settings.web_origins[0]
    async with jobs.session() as db:
        found = (
            await db.execute(
                select(User.email, User.locale).where(
                    *_active_superadmin(uuid.UUID(user_id)), *_wants(kind)
                )
            )
        ).one_or_none()
        if found is None:
            logger.info(
                "Superadmin alert dropped: the recipient is no longer a superadmin or opted out"
            )
            return
        to, chosen = found
        locale = pick(chosen, settings.default_locale)
        texts = TEXTS[locale]
        if kind == "superadmin":
            account = await db.scalar(
                select(User.email).where(*_active_superadmin(uuid.UUID(object_id)))
            )
            if account is None:
                logger.info("Superadmin alert dropped: the account is no longer a superadmin")
                return
            actor = (
                await db.scalar(select(User.email).where(User.id == uuid.UUID(actor_id)))
                if actor_id
                else None
            )
            subject = texts["superadmin.subject"].format(email=account)
            body = texts["superadmin.body"].format(
                actor=actor or texts["superadmin.unknown"], email=account
            )
            quote = ""
            url = f"{origin}/admin/users/{object_id}"
            button, why = texts["superadmin.button"], texts["superadmin.why"]
        else:
            row = await db.get(Feedback, uuid.UUID(object_id))
            if row is None:
                logger.info("Superadmin alert dropped: the feedback no longer exists")
                return
            sender = row.context.get("user") or {}
            who = sender.get("name") or sender.get("email") or "?"
            kind_name = texts[f"kind.{row.kind.value}"]
            subject = texts["feedback.subject"].format(kind=kind_name)
            body = texts["feedback.body"].format(who=who, kind=kind_name)
            quote = row.text if len(row.text) <= EXCERPT else f"{row.text[:EXCERPT]}…"
            url = f"{origin}/admin/feedback?item={row.id}"
            button, why = texts["feedback.button"], texts["feedback.why"]
    subject = " ".join(subject.split())  # No line breaks in headers.
    text = body + (f"\n\n{quote}" if quote else "") + f"\n\n{texts['open']} {url}\n\n{why}\n"
    page = f"<p>{html.escape(body)}</p>"
    if quote:
        page += f"<blockquote><p>{html.escape(quote).replace(chr(10), '<br>')}</p></blockquote>"
    page += (
        f"{mail.button(url, button)}"
        f'<p>{html.escape(texts["open"])} <a href="{html.escape(url)}">{html.escape(url)}</a></p>'
        f"<p>{html.escape(why)}</p>"
    )
    msg = mail.message(settings, to=to, subject=subject, text=text, html=page, locale=locale)
    await mail.send(settings, msg)
    logger.info("Superadmin alert sent", extra={"kind": kind})
