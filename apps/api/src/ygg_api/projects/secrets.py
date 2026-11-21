"""Project secrets: named values that members encrypt under the project's keys, such as the
key of the de-identification UID mapping (spec §7). The server stores each as `EncryptedText`
whose ciphertext is a `project-secret` small object, and never opens it.

Admins set them (`manifest.edit`). Admins and members who upload (`data.upload`, which needs the
de-identification key) read them; other members do not (owner's decision, 21 November 2026). Clients create a
secret with ``POST …/secrets/{name}``, which answers 409 ``secret-exists`` when it is there
already: two admins creating one at once keep the first, and the second reads and uses it.
``PUT`` replaces, for deliberate rotation only: it changes what the secret derives, so
re-uploads would no longer map to the same UIDs.
"""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Path, Response
from sqlalchemy import select

from ygg_api import audit
from ygg_api.auth.sessions import CurrentAuth
from ygg_api.db import Session
from ygg_api.errors import ProblemError
from ygg_api.projects.authz import Permission, ProjectAccess, allowed
from ygg_api.projects.epochs import check_current
from ygg_api.projects.models import ProjectSecret
from ygg_api.schema import ApiModel, EncryptedText

SecretName = Annotated[str, Path(pattern=r"^[a-z0-9][a-z0-9.-]{0,63}$")]


class SecretOut(ApiModel):
    name: str
    value: EncryptedText
    updated_at: datetime

    @classmethod
    def of(cls, secret: ProjectSecret) -> SecretOut:
        return cls(
            name=secret.name,
            value=EncryptedText.model_validate(secret.value),
            updated_at=secret.updated_at,
        )


router = APIRouter(prefix="/projects/{project_id}/secrets", tags=["projects"])


READERS = frozenset({Permission.MANIFEST_EDIT, Permission.DATA_UPLOAD})
"""The permissions, any of which lets a member read the secrets. By role and flags, not by
status, so an admin still reads them while the project is read-only or archived."""


@router.get("", responses={403: {"description": "Only admins and uploaders read secrets"}})
async def list_secrets(
    access: Annotated[ProjectAccess, allowed(Permission.DATA_READ)], db: Session
) -> list[SecretOut]:
    if not READERS & access.permissions:
        raise ProblemError(403, "forbidden", "Only admins and uploaders read project secrets.")
    secrets = await db.scalars(
        select(ProjectSecret)
        .where(ProjectSecret.project_id == access.project.id)
        .order_by(ProjectSecret.name)
    )
    return [SecretOut.of(secret) for secret in secrets]


@router.post(
    "/{name}",
    status_code=201,
    responses={409: {"description": "The secret exists (`secret-exists`): read it instead"}},
)
async def create_secret(
    name: SecretName,
    body: EncryptedText,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT, lock=True)],
    auth: CurrentAuth,
    db: Session,
) -> SecretOut:
    """Create a secret, encrypted under the current epoch, unless it exists (409).

    The project row is locked, so of two concurrent creations the first stores its value and the
    second gets 409 and keeps the stored one.
    """
    project = access.project
    check_current(project, body.epoch)
    if await db.get(ProjectSecret, (project.id, name)) is not None:
        raise ProblemError(409, "secret-exists", "The project already has this secret.")
    secret = ProjectSecret(project_id=project.id, name=name, value=body.model_dump(mode="json"))
    db.add(secret)
    await audit.append(
        db,
        audit.AuditAction.SECRET_UPDATE,
        actor_id=auth.user.id,
        object_id=body.id,
        project_id=project.id,
    )
    await db.commit()
    await db.refresh(secret)
    return SecretOut.of(secret)


@router.put("/{name}", responses={201: {"description": "Created"}})
async def put_secret(
    name: SecretName,
    body: EncryptedText,
    response: Response,
    access: Annotated[ProjectAccess, allowed(Permission.MANIFEST_EDIT, lock=True)],
    auth: CurrentAuth,
    db: Session,
) -> SecretOut:
    """Set or replace a secret, encrypted under the current epoch (201 when new).

    Replacing is a deliberate rotation; clients create secrets with ``POST`` (create-only).
    """
    project = access.project
    check_current(project, body.epoch)
    value = body.model_dump(mode="json")
    secret = await db.get(ProjectSecret, (project.id, name))
    if secret is None:
        secret = ProjectSecret(project_id=project.id, name=name, value=value)
        db.add(secret)
        response.status_code = 201
    else:
        secret.value = value
    await audit.append(
        db,
        audit.AuditAction.SECRET_UPDATE,
        actor_id=auth.user.id,
        object_id=body.id,
        project_id=project.id,
    )
    await db.commit()
    await db.refresh(secret)
    return SecretOut.of(secret)
