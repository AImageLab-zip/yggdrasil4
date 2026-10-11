"""Outgoing email over SMTP (Mailpit in development).

Callers build a message with ``message()`` and send it from a background job with ``send()``,
never from a request: the request enqueues the job in its own transaction.
"""

import asyncio
import html as html_text
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import make_msgid

from ygg_api.settings import Settings

SMTP_TIMEOUT_SECONDS = 30


def signature(settings: Settings) -> tuple[str, str]:
    """The line every email ends with, as text and as HTML: the installation's institution
    (``YGG_INSTITUTION_NAME``, WP-79), or nothing when it names none."""
    name = settings.institution_name
    if not name:
        return "", ""
    return (
        f"\n-- \nYggdrasil at {name}\n",
        f'<p style="color:#666;font-size:12px">Yggdrasil at {html_text.escape(name)}</p>',
    )


def message(settings: Settings, *, to: str, subject: str, text: str, html: str) -> EmailMessage:
    """A plain-text message with an HTML alternative, both ending with the signature."""
    text_end, html_end = signature(settings)
    msg = EmailMessage()
    msg["From"] = settings.smtp_from
    msg["To"] = to
    msg["Subject"] = subject
    msg["Message-ID"] = make_msgid(domain=settings.webauthn_rp_id)
    msg.set_content(text + text_end)
    msg.add_alternative(html + html_end, subtype="html")
    return msg


def _connect(settings: Settings, timeout: float) -> smtplib.SMTP:
    """An SMTP connection, secured and logged in as the settings say."""
    host, port = settings.smtp_host, settings.smtp_port
    smtp: smtplib.SMTP
    if settings.smtp_security == "tls":
        smtp = smtplib.SMTP_SSL(host, port, timeout=timeout, context=ssl.create_default_context())
    else:
        smtp = smtplib.SMTP(host, port, timeout=timeout)
    try:
        if settings.smtp_security == "starttls":
            smtp.starttls(context=ssl.create_default_context())
        if settings.smtp_username:
            password = settings.smtp_password.get_secret_value() if settings.smtp_password else ""
            smtp.login(settings.smtp_username, password)
    except BaseException:
        smtp.close()
        raise
    return smtp


def _send(settings: Settings, msg: EmailMessage) -> None:
    with _connect(settings, SMTP_TIMEOUT_SECONDS) as smtp:
        smtp.send_message(msg)


def _probe(settings: Settings, timeout: float) -> None:
    with _connect(settings, timeout) as smtp:
        code, _ = smtp.noop()
        if code != 250:
            raise smtplib.SMTPResponseException(code, b"NOOP refused")


async def send(settings: Settings, msg: EmailMessage) -> None:
    await asyncio.to_thread(_send, settings, msg)


async def probe(settings: Settings, socket_timeout: float) -> None:
    """Raise unless the SMTP server accepts a connection (and the login) and answers NOOP."""
    await asyncio.to_thread(_probe, settings, socket_timeout)
