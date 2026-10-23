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
from ygg_api.i18n import catalog, format_datetime, pick
from ygg_api.settings import get_settings

KEYS_NOTICE_TASK = "auth.send_keys_notice"

TEXTS = catalog(
    "keys-notice",
    {
        "en": {
            "subject": "Your Yggdrasil keys were replaced",
            "started-over": "someone signed in to your account chose to start over with new keys",
            "reset": "an operator reset your account's keys",
            "replaced": "Your keys were replaced on {when}: {how}.",
            "you": "If this was you, nothing else is needed: your project admins share each "
            "project's key with your new keys once they have compared a safety code with you.",
            "not-you": "If this was not you, tell your project admins at once and do not confirm "
            "a safety code you did not see yourself. Then check your account's signed-in "
            "devices:",
            "button": "Check signed-in devices",
        },
        "it": {
            "subject": "Le tue chiavi Yggdrasil sono state sostituite",
            "started-over": "qualcuno che ha eseguito l'accesso al tuo account ha scelto di "
            "ricominciare con nuove chiavi",
            "reset": "un gestore ha reimpostato le chiavi del tuo account",
            "replaced": "Le tue chiavi sono state sostituite il {when}: {how}.",
            "you": "Se sei stato tu, non serve altro: gli amministratori dei tuoi progetti "
            "condividono la chiave di ogni progetto con le tue nuove chiavi dopo aver confrontato "
            "con te un codice di sicurezza.",
            "not-you": "Se non sei stato tu, avvisa subito gli amministratori dei tuoi progetti e "
            "non confermare un codice di sicurezza che non hai visto tu stesso. Poi controlla i "
            "dispositivi connessi al tuo account:",
            "button": "Controlla i dispositivi connessi",
        },
    },
)

logger = logging.getLogger(__name__)


@jobs.app.task(name=KEYS_NOTICE_TASK, retry=procrastinate.RetryStrategy(max_attempts=4, wait=15))
async def send_keys_notice(user_id: str, replaced_at: str, started_over: bool) -> None:
    """Email the account that its keys were replaced at ``replaced_at`` (ISO 8601, UTC)."""
    async with jobs.session() as db:
        found = (
            await db.execute(select(User.email, User.locale).where(User.id == uuid.UUID(user_id)))
        ).one_or_none()
    if found is None:
        logger.info("Keys notice dropped: the account no longer exists")
        return
    to, chosen = found
    settings = get_settings()
    locale = pick(chosen, settings.default_locale)
    texts = TEXTS[locale]
    when = format_datetime(datetime.fromisoformat(replaced_at), locale)
    how = texts["started-over" if started_over else "reset"]
    replaced = texts["replaced"].format(when=when, how=how)
    url = f"{settings.web_origins[0]}/security"
    text = f"{replaced}\n\n{texts['you']}\n\n{texts['not-you']} {url}\n"
    page = (
        f"<p>{html.escape(replaced)}</p><p>{html.escape(texts['you'])}</p>"
        f"<p>{html.escape(texts['not-you'])} "
        f'<a href="{html.escape(url)}">{html.escape(url)}</a></p>'
        f"{mail.button(url, texts['button'])}"
    )
    subject = texts["subject"]
    msg = mail.message(settings, to=to, subject=subject, text=text, html=page, locale=locale)
    await mail.send(settings, msg)
    logger.info("Keys notice sent")
