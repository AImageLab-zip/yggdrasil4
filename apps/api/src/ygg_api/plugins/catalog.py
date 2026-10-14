"""The installation's plugin catalog (WP-103, spec §13, docs/architecture.md §36).

A superadmin adds a third-party web plugin from its two files: the package manifest
(`yggdrasil-plugin.json`, `urn:ygg:schema:plugin:package:1`) and its one ES module, whose bytes
must match the manifest's `integrity` (SHA-384). Entries are added disabled; an enabled entry is
listed publicly (``GET /v1/plugins``) and its module served from this origin
(``GET /v1/plugins/{id}/module.js``), so the web app loads it under its CSP (`script-src 'self'`)
with the integrity checked by the browser.

**Enabling a plugin trusts its code like the app's own.** It runs in every member's page with the
app's privileges: it sees what the page decrypts (never the private keys, which stay in the crypto
worker). The integrity pins the bytes the superadmin reviewed; it is no protection against the
server, which serves the app itself.

Package IDs stay out of the reserved `ygg` namespace, and every plugin a package provides lies in
its own namespace, so two packages never provide the same ref; enabling a version disables the
package's other versions. The catalog is plaintext instance metadata (spec §4) and every change is
on the instance audit chain.
"""

import base64
import hashlib
import json
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, NoReturn

from fastapi import APIRouter, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit, contracts
from ygg_api.auth.models import User
from ygg_api.auth.sessions import Superadmin
from ygg_api.db import Session
from ygg_api.errors import InvalidParam, ProblemError
from ygg_api.plugins.models import PluginEntry
from ygg_api.schema import ApiModel, Base64Bytes, byte_length

router = APIRouter(prefix="/plugins", tags=["plugins"])
admin_router = APIRouter(prefix="/admin/plugins", tags=["admin"])

PACKAGE = "urn:ygg:schema:plugin:package:1"
MAX_MANIFEST_BYTES = 16384
MAX_MODULE_BYTES = 4 * 2**20
"""A plugin is one ES module of at most 4 MiB (the catalog keeps it in the database)."""
MAX_ERRORS = 20

ManifestBytes = Annotated[Base64Bytes, byte_length(1, MAX_MANIFEST_BYTES)]
ModuleBytes = Annotated[Base64Bytes, byte_length(1, MAX_MODULE_BYTES)]

ADD = audit.AuditAction.PLUGIN_ADD
ENABLE = audit.AuditAction.PLUGIN_ENABLE
DISABLE = audit.AuditAction.PLUGIN_DISABLE
REMOVE = audit.AuditAction.PLUGIN_REMOVE

MODULE_HEADERS = {"Cache-Control": "public, max-age=31536000, immutable"}
"""An entry's module never changes (a new version is a new entry), so browsers keep it."""


class InstalledPlugin(ApiModel):
    """An enabled plugin, as every web app loads it."""

    id: uuid.UUID
    plugin_id: str
    version: str
    name: str
    api_version: str
    """The plugin API version the plugin is built against (`apiVersion`)."""
    provides: dict[str, list[str]]
    """The modality plugins and annotation types it registers, by ref."""
    integrity: str
    """The module's Subresource Integrity (`sha384-…`), which the web app loads it with."""
    url: str
    """Where the module is served, on this origin."""


class AdminPluginEntry(ApiModel):
    """A catalog entry as superadmins see it, disabled ones included."""

    id: uuid.UUID
    plugin_id: str
    version: str
    manifest: dict[str, Any]
    """The package manifest (`urn:ygg:schema:plugin:package:1`)."""
    integrity: str
    module_size: int
    url: str
    enabled_at: datetime | None
    created_by: uuid.UUID | None
    """The superadmin who added it; null once that account is deleted."""
    created_by_email: str | None
    created_at: datetime
    updated_at: datetime


class PluginIn(ApiModel):
    """A plugin package: the manifest file's bytes and the module's exact bytes."""

    manifest_bytes: ManifestBytes
    module_bytes: ModuleBytes


def module_url(entry_id: uuid.UUID) -> str:
    return f"/v1/plugins/{entry_id}/module.js"


def integrity_of(module: bytes) -> str:
    """The Subresource Integrity of ``module``: `sha384-` and its base64 SHA-384."""
    return "sha384-" + base64.b64encode(hashlib.sha384(module).digest()).decode("ascii")


def _invalid(detail: str, problems: list[InvalidParam], slug: str = "plugin-invalid") -> NoReturn:
    raise ProblemError(422, slug, detail, errors=problems[:MAX_ERRORS])


def parse_package(manifest_bytes: bytes, module: bytes) -> dict[str, Any]:
    """The package manifest of ``manifest_bytes``, checked against its schema and rules and
    against ``module`` (422 otherwise)."""
    at = "/body/manifestBytes"
    try:
        manifest = json.loads(manifest_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        _invalid(
            "The package manifest is not JSON text.",
            [InvalidParam(pointer=at, detail=str(exc), code="json")],
        )
    if not isinstance(manifest, dict):
        _invalid(
            "The package manifest must hold a JSON object.",
            [InvalidParam(pointer=at, detail="Not an object.", code="type")],
        )
    if problems := [
        InvalidParam(
            pointer=at + "".join(f"/{part}" for part in error.absolute_path),
            detail=error.message,
            code=str(error.validator),
        )
        for error in contracts.validator(PACKAGE).iter_errors(manifest)
    ]:
        _invalid("The package manifest does not pass validation.", problems)
    package_id: str = manifest["id"]
    outside = [
        InvalidParam(
            pointer=f"{at}/provides/{kind}/{index}",
            detail=f"{ref} is outside the package's namespace {package_id}.",
            code="plugin-namespace",
        )
        for kind, refs in manifest["provides"].items()
        for index, ref in enumerate(refs)
        if (plugin := ref.split("@")[0]) != package_id and not plugin.startswith(package_id + ".")
    ]
    if outside:
        _invalid("The package provides plugins outside its namespace.", outside)
    try:
        module.decode("utf-8")
    except UnicodeDecodeError as exc:
        _invalid(
            "The module is not UTF-8 text.",
            [InvalidParam(pointer="/body/moduleBytes", detail=str(exc), code="utf-8")],
        )
    if integrity_of(module) != manifest["integrity"]:
        _invalid(
            "The module does not match the manifest's integrity.",
            [
                InvalidParam(
                    pointer=f"{at}/integrity",
                    detail="The SHA-384 of the module differs.",
                    code="integrity",
                )
            ],
            "plugin-integrity",
        )
    return manifest


def _refs(entry: PluginEntry) -> set[str]:
    provides: dict[str, list[str]] = entry.manifest["provides"]
    return {ref for refs in provides.values() for ref in refs}


def _installed(row: PluginEntry) -> InstalledPlugin:
    return InstalledPlugin(
        id=row.id,
        plugin_id=row.plugin_id,
        version=row.version,
        name=row.manifest["name"],
        api_version=row.manifest["apiVersion"],
        provides=row.manifest["provides"],
        integrity=row.integrity,
        url=module_url(row.id),
    )


async def _admin_out(db: AsyncSession, row: PluginEntry) -> AdminPluginEntry:
    email = None
    if row.created_by is not None:
        email = await db.scalar(select(User.email).where(User.id == row.created_by))
    return AdminPluginEntry(
        id=row.id,
        plugin_id=row.plugin_id,
        version=row.version,
        manifest=row.manifest,
        integrity=row.integrity,
        module_size=row.module_size,
        url=module_url(row.id),
        enabled_at=row.enabled_at,
        created_by=row.created_by,
        created_by_email=email,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


async def _locked(db: AsyncSession, entry_id: uuid.UUID) -> PluginEntry:
    row = await db.scalar(select(PluginEntry).where(PluginEntry.id == entry_id).with_for_update())
    if row is None:
        raise ProblemError(404, "not-found", "No such plugin.")
    return row


# --- Every web app ----------------------------------------------------------------------------


@router.get("")
async def list_installed(db: Session) -> list[InstalledPlugin]:
    """The enabled plugins, in the order they were enabled. Public: the web app loads them before
    anyone signs in, and they describe programs, not patients."""
    rows = await db.scalars(
        select(PluginEntry)
        .where(PluginEntry.enabled_at.is_not(None))
        .order_by(PluginEntry.enabled_at, PluginEntry.id)
    )
    return [_installed(row) for row in rows]


@router.get(
    "/{entry_id}/module.js",
    response_class=Response,
    responses={200: {"content": {"text/javascript": {}}}},
)
async def get_module(entry_id: uuid.UUID, db: Session) -> Response:
    """An enabled plugin's ES module, exactly as added (404 for disabled and unknown ones)."""
    row = await db.scalar(
        select(PluginEntry).where(PluginEntry.id == entry_id, PluginEntry.enabled_at.is_not(None))
    )
    if row is None:
        raise ProblemError(404, "not-found", "No such plugin.")
    return Response(
        content=row.module, media_type="text/javascript; charset=utf-8", headers=MODULE_HEADERS
    )


# --- Superadmins ------------------------------------------------------------------------------


@admin_router.get("")
async def list_plugins(_: Superadmin, db: Session) -> list[AdminPluginEntry]:
    """Every entry, newest first."""
    rows = await db.scalars(
        select(PluginEntry).order_by(PluginEntry.created_at.desc(), PluginEntry.id.desc())
    )
    return [await _admin_out(db, row) for row in rows]


@admin_router.post("", status_code=201)
async def add_plugin(body: PluginIn, auth: Superadmin, db: Session) -> AdminPluginEntry:
    """Add a plugin package, disabled. The manifest must pass its schema and rules (422
    `plugin-invalid`) and the module match its integrity (422 `plugin-integrity`); one entry per
    package ID and version (409 `plugin-duplicate`)."""
    manifest = parse_package(body.manifest_bytes, body.module_bytes)
    taken = await db.scalar(
        select(PluginEntry.id).where(
            PluginEntry.plugin_id == manifest["id"], PluginEntry.version == manifest["version"]
        )
    )
    if taken is not None:
        raise ProblemError(
            409, "plugin-duplicate", "The catalog already holds this version of the plugin."
        )
    row = PluginEntry(
        plugin_id=manifest["id"],
        version=manifest["version"],
        manifest=manifest,
        module=body.module_bytes,
        module_size=len(body.module_bytes),
        integrity=manifest["integrity"],
        created_by=auth.user.id,
    )
    db.add(row)
    await db.flush()
    await audit.append(db, ADD, actor_id=auth.user.id, object_id=row.id, instance=True)
    await db.commit()
    await db.refresh(row)
    return await _admin_out(db, row)


@admin_router.post("/{entry_id}/enable")
async def enable_plugin(entry_id: uuid.UUID, auth: Superadmin, db: Session) -> AdminPluginEntry:
    """Load the plugin in every web app from their next start. Enabling a version disables the
    package's other versions; enabling an enabled entry changes nothing."""
    row = await _locked(db, entry_id)
    if row.enabled_at is None:
        others = (
            await db.scalars(
                select(PluginEntry)
                .where(PluginEntry.enabled_at.is_not(None), PluginEntry.id != row.id)
                .with_for_update()
            )
        ).all()
        for other in others:
            if other.plugin_id == row.plugin_id:
                other.enabled_at = None
                await audit.append(
                    db, DISABLE, actor_id=auth.user.id, object_id=other.id, instance=True
                )
            elif clash := sorted(_refs(other) & _refs(row)):
                # Namespaces nest (`org.example` and `org.example.rating`), so refs can meet.
                raise ProblemError(
                    409,
                    "plugin-conflict",
                    f"{other.plugin_id} {other.version} already provides {', '.join(clash)}.",
                )
        row.enabled_at = datetime.now(UTC)
        await audit.append(db, ENABLE, actor_id=auth.user.id, object_id=row.id, instance=True)
    await db.commit()
    await db.refresh(row)
    return await _admin_out(db, row)


@admin_router.post("/{entry_id}/disable")
async def disable_plugin(entry_id: uuid.UUID, auth: Superadmin, db: Session) -> AdminPluginEntry:
    """Stop loading the plugin from the web apps' next start. Annotations its types wrote stay;
    without the plugin, members' apps cannot show or edit them."""
    row = await _locked(db, entry_id)
    if row.enabled_at is not None:
        row.enabled_at = None
        await audit.append(db, DISABLE, actor_id=auth.user.id, object_id=row.id, instance=True)
    await db.commit()
    await db.refresh(row)
    return await _admin_out(db, row)


@admin_router.delete("/{entry_id}", status_code=204)
async def remove_plugin(entry_id: uuid.UUID, auth: Superadmin, db: Session) -> None:
    """Remove a disabled entry and its module (409 `plugin-enabled` while it is enabled)."""
    row = await _locked(db, entry_id)
    if row.enabled_at is not None:
        raise ProblemError(409, "plugin-enabled", "Disable the plugin before removing it.")
    await db.delete(row)
    await audit.append(db, REMOVE, actor_id=auth.user.id, object_id=entry_id, instance=True)
    await db.commit()
