"""The email that tells the admin who started an export that it is ready (architecture §18).

It links the project's Exports page, never the download link: the server cannot recover the
token, and a link in an email would outlive the inbox's care. The email is dropped when the
export is gone or no longer ready by the time the job runs (revoked, expired, project deleted).
"""

import html
import logging
import uuid

import procrastinate
from sqlalchemy import select

from ygg_api import jobs, mail
from ygg_api.auth.models import User
from ygg_api.exports.models import Export, ExportStatus
from ygg_api.i18n import catalog, format_datetime, pick
from ygg_api.projects.models import Project
from ygg_api.settings import get_settings

logger = logging.getLogger(__name__)

TEXTS = catalog(
    "export-ready",
    {
        "en": {
            "subject": "Export ready in {title}",
            "ready": "The export you started in the Yggdrasil project “{title}” is ready.",
            "copy": "Copy its download link on the project's Export page:",
            "deleted": "The archive is deleted on {expires}.",
            "button": "Open the Export page",
        },
        "it": {
            "subject": "Esportazione pronta in {title}",
            "ready": "L'esportazione che hai avviato nel progetto Yggdrasil “{title}” è pronta.",
            "copy": "Copia il suo link di download nella pagina Esportazione del progetto:",
            "deleted": "L'archivio viene eliminato il {expires}.",
            "button": "Apri la pagina Esportazione",
        },
    },
)


@jobs.app.task(
    name="exports.send_ready_email", retry=procrastinate.RetryStrategy(max_attempts=4, wait=15)
)
async def send_ready_email(export_id: str) -> None:
    async with jobs.session() as db:
        found = (
            await db.execute(
                select(Export, Project.title, User.email, User.locale)
                .join(Project, Project.id == Export.project_id)
                .join(User, User.id == Export.created_by)
                .where(Export.id == uuid.UUID(export_id))
            )
        ).first()
    if found is None or found[0].status is not ExportStatus.READY:
        logger.info("Export-ready email dropped: the export is gone or no longer ready")
        return
    export, title, email, chosen = found
    settings = get_settings()
    locale = pick(chosen, settings.default_locale)
    texts = TEXTS[locale]
    page = f"{settings.web_origins[0].rstrip('/')}/projects/{export.project_id}/export"
    expires = format_datetime(export.expires_at, locale) if export.expires_at else ""
    title = " ".join(title.split())  # No line breaks in headers.
    ready = texts["ready"].format(title=title)
    deleted = texts["deleted"].format(expires=expires)
    text = f"{ready}\n\n{texts['copy']} {page}\n{deleted}\n"
    body = (
        f"<p>{html.escape(ready)}</p>{mail.button(page, texts['button'])}"
        f'<p>{html.escape(texts["copy"])} <a href="{html.escape(page)}">{html.escape(page)}</a>'
        f"</p><p>{html.escape(deleted)}</p>"
    )
    subject = texts["subject"].format(title=title)
    msg = mail.message(settings, to=email, subject=subject, text=text, html=body, locale=locale)
    await mail.send(settings, msg)
    logger.info("Export-ready email sent")
