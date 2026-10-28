"""What a demo project publishes to its visitors (spec §9, architecture §4.11).

A visitor of a demo project sees, besides its images:

- the annotations an admin **published** (`annotations.published`): known answers, a reference
  reading;
- every annotation of the tasks its admins made **public** (`projects.public_tasks`);
- **processors' outputs**: their annotations (proposals included) and derived series.

Drafts and second readings of hidden repeat items are never shown, nor the masks of annotations
that are not. A visitor reads no log, so its client takes these on the server's word, as it
takes the project's key (an open project's server holds it anyway), and shows them as published
by the project, not verified against the log.

A visitor never learns who wrote what: a member's annotation names its author by a pseudonym,
an ID keyed by the server's secret, the project and the account, which is the same for one
author across the project and links to nothing else. The member's signature, the annotation
session and the admin who migrated a revision are left out.
"""

import hashlib
import hmac
import uuid

from sqlalchemy import ColumnElement, and_, false, or_

from ygg_api.annotations.models import FIRST_READING, Annotation, AnnotationStatus
from ygg_api.projects.models import Project
from ygg_api.settings import Settings


def shown(project: Project) -> ColumnElement[bool]:
    """The annotations of ``project`` its visitors see (not drafts, not second readings): the
    published ones, those of its public tasks and processors' outputs."""
    tasks: ColumnElement[bool] = (
        Annotation.task_id.in_(project.public_tasks) if project.public_tasks else false()
    )
    return and_(
        Annotation.status != AnnotationStatus.DRAFT,
        Annotation.reading == FIRST_READING,
        or_(Annotation.published, tasks, Annotation.author_processor.is_not(None)),
    )


def pseudonym(settings: Settings, project_id: uuid.UUID, user_id: uuid.UUID) -> uuid.UUID:
    """The ID a visitor of the project sees for member ``user_id``: stable within the project,
    meaningless outside it, and not computable without the server's secret."""
    key = hmac.digest(
        settings.auth_pepper.get_secret_value().encode(), b"visitor-pseudonym", hashlib.sha256
    )
    digest = hmac.digest(key, project_id.bytes + user_id.bytes, hashlib.sha256)
    # A version 8 (custom) UUID, RFC 9562 §5.8.
    raw = bytearray(digest[:16])
    raw[6] = (raw[6] & 0x0F) | 0x80
    raw[8] = (raw[8] & 0x3F) | 0x80
    return uuid.UUID(bytes=bytes(raw))
