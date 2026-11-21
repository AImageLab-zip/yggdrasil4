"""The setup draft of a project: the manifest its admins are writing before they publish it.

Admins' browsers seal the draft (the exact manifest JSON, the encrypted-text switch and the
note to members that publishing a later version emails) as one
`project-text` small object whose object ID is the project's (specs/ygg1 §4), under the current
epoch, so a second admin or another device of the same admin continues it. The server stores the
ciphertext with the plaintext metadata spec §4 lists and never opens it. Only `manifest.edit`
(admins) reads or writes it, so members never receive it.

Each write names the revision it replaces (0 when there is none): a write over a revision that
changed since gets 409 ``draft-changed``, and the client then takes the stored draft. Writes
are autosaves, so they are not audited: the publication of the manifest is (architecture §4.7).
"""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import Field
from sqlalchemy import delete

from ygg_api.auth.sessions import CurrentAuth
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.projects import notices
from ygg_api.projects.authz import Permission, ProjectAccess, allowed
from ygg_api.projects.epochs import check_current
from ygg_api.projects.manifests import MAX_MANIFEST_CHARS
from ygg_api.projects.models import SetupDraft
from ygg_api.schema import ApiModel, Base64Bytes, byte_length

MAX_DRAFT_BYTES = 4 * MAX_MANIFEST_CHARS + 6 * notices.MAX_NOTE + 1024
"""A manifest and a note to members of the largest sizes in UTF-8 (the note's characters at most
six bytes each, JSON-escaped), their JSON wrapping and the small object's overhead."""


class DraftIn(ApiModel):
    base: Annotated[int, Field(ge=0)]
    """The revision this write replaces, as the client last read it; 0 when there was none."""
    epoch: Annotated[int, Field(ge=1)]
    """The project key epoch the draft is sealed under: the current one."""
    enc: Annotated[Base64Bytes, byte_length(1, MAX_DRAFT_BYTES)]
    """The `project-text` small object, its object ID the project's."""


class DraftOut(ApiModel):
    epoch: int
    enc: Base64Bytes
    revision: int
    """1 for the first write, one more for each later one."""
    updated_by: UUID | None
    updated_at: datetime

    @classmethod
    def of(cls, draft: SetupDraft) -> DraftOut:
        return cls(
            epoch=draft.epoch,
            enc=draft.enc,
            revision=draft.revision,
            updated_by=draft.updated_by,
            updated_at=draft.updated_at,
        )


router = APIRouter(prefix="/projects/{project_id}/setup-draft", tags=["projects"])


@router.get("")
async def get_setup_draft(
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT)], db: Session
) -> DraftOut | None:
    """The stored setup draft, or null when there is none."""
    draft = await db.get(SetupDraft, access.project.id)
    return DraftOut.of(draft) if draft else None


@router.put(
    "",
    responses={409: {"description": "Another write came first (`draft-changed`): read it instead"}},
)
async def put_setup_draft(
    body: DraftIn,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT, lock=True)],
    auth: CurrentAuth,
    db: Session,
) -> DraftOut:
    """Replace the draft, if it is still at revision ``base`` (409 ``draft-changed`` if not)."""
    project = access.project
    check_current(project, body.epoch)
    draft = await db.get(SetupDraft, project.id, with_for_update=True)
    if (draft.revision if draft else 0) != body.base:
        raise ProblemError(409, "draft-changed", "The draft changed since it was read.")
    if draft is None:
        draft = SetupDraft(project_id=project.id, revision=0)
        db.add(draft)
    draft.epoch = body.epoch
    draft.enc = body.enc
    draft.revision += 1
    draft.updated_by = auth.user.id
    draft.updated_at = datetime.now().astimezone()
    await db.commit()
    await db.refresh(draft)
    return DraftOut.of(draft)


@router.delete("", status_code=204)
async def delete_setup_draft(
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT, lock=True)], db: Session
) -> Response:
    """Forget the draft: once it is published, or when an admin discards it."""
    await db.execute(delete(SetupDraft).where(SetupDraft.project_id == access.project.id))
    await db.commit()
    return Response(status_code=204)
