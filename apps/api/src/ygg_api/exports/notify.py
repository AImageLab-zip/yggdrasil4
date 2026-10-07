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
from ygg_api.projects.models import Project
from ygg_api.settings import get_settings

logger = logging.getLogger(__name__)


@jobs.app.task(
    name="exports.send_ready_email", retry=procrastinate.RetryStrategy(max_attempts=4, wait=15)
)
async def send_ready_email(export_id: str) -> None:
    async with jobs.session() as db:
        found = (
            await db.execute(
                select(Export, Project.title, User.email)
                .join(Project, Project.id == Export.project_id)
                .join(User, User.id == Export.created_by)
                .where(Export.id == uuid.UUID(export_id))
            )
        ).first()
    if found is None or found[0].status is not ExportStatus.READY:
        logger.info("Export-ready email dropped: the export is gone or no longer ready")
        return
    export, title, email = found
    settings = get_settings()
    page = f"{settings.web_origins[0].rstrip('/')}/projects/{export.project_id}/exports"
    expires = export.expires_at.strftime("%Y-%m-%d %H:%M UTC") if export.expires_at else ""
    text = (
        f"The export you started in the Yggdrasil project “{title}” is ready.\n\n"
        f"Copy its download link on the project's Exports page: {page}\n"
        f"The archive is deleted on {expires}.\n"
    )
    body = (
        f"<p>The export you started in the Yggdrasil project <strong>{html.escape(title)}"
        "</strong> is ready.</p>"
        f'<p>Copy its download link on the project\'s <a href="{html.escape(page)}">Exports '
        f"page</a>.</p><p>The archive is deleted on {html.escape(expires)}.</p>"
    )
    subject = "Export ready in " + " ".join(title.split())
    await mail.send(
        settings, mail.message(settings, to=email, subject=subject, text=text, html=body)
    )
    logger.info("Export-ready email sent")
