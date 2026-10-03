"""Outgoing email over SMTP (Mailpit in development).

Callers build a message with ``message()`` and send it from a background job with ``send()``,
never from a request: the request enqueues the job in its own transaction.
"""

import asyncio
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import make_msgid

from ygg_api.settings import Settings

SMTP_TIMEOUT_SECONDS = 30


def message(settings: Settings, *, to: str, subject: str, text: str, html: str) -> EmailMessage:
    """A plain-text message with an HTML alternative."""
    msg = EmailMessage()
    msg["From"] = settings.smtp_from
    msg["To"] = to
    msg["Subject"] = subject
    msg["Message-ID"] = make_msgid(domain=settings.webauthn_rp_id)
    msg.set_content(text)
    msg.add_alternative(html, subtype="html")
    return msg


def _send(settings: Settings, msg: EmailMessage) -> None:
    host, port = settings.smtp_host, settings.smtp_port
    smtp: smtplib.SMTP
    if settings.smtp_security == "tls":
        smtp = smtplib.SMTP_SSL(
            host, port, timeout=SMTP_TIMEOUT_SECONDS, context=ssl.create_default_context()
        )
    else:
        smtp = smtplib.SMTP(host, port, timeout=SMTP_TIMEOUT_SECONDS)
    with smtp:
        if settings.smtp_security == "starttls":
            smtp.starttls(context=ssl.create_default_context())
        if settings.smtp_username:
            password = settings.smtp_password.get_secret_value() if settings.smtp_password else ""
            smtp.login(settings.smtp_username, password)
        smtp.send_message(msg)


async def send(settings: Settings, msg: EmailMessage) -> None:
    await asyncio.to_thread(_send, settings, msg)
