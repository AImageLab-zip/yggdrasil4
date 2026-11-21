"""The installation's plugin catalog (spec §13, docs/architecture.md §36).

A superadmin adds a third-party web plugin from its files: the package manifest
(`yggdrasil-plugin.json`, `urn:ygg:schema:plugin:package:1`), its one ES module, whose bytes
must match the manifest's `integrity` (SHA-384), and since contracts 1.52.0 the files the manifest
lists beside it (message catalogs and images), each matching its own integrity. Entries are added
disabled; an enabled entry is listed publicly (``GET /v1/plugins``) and its module and files served
from this origin (``GET /v1/plugins/{id}/module.js``, ``…/files/{name}``), so the web app loads
them under its CSP (`script-src 'self'`, `img-src 'self'`) with the integrity checked by the
browser.

Images are served as images only: with their own type, `nosniff` and a sandboxing
`Content-Security-Policy`, so an SVG opened by itself runs no script on this origin (in an
`<img>`, SVG never does). SVGs with scripts, foreign objects or entity declarations are refused
anyway, and every image's first bytes must be of the type its name says.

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
import re
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Literal, NoReturn

from fastapi import APIRouter, Response
from pydantic import Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import audit, contracts, jobs
from ygg_api.auth.models import User
from ygg_api.auth.sessions import Superadmin
from ygg_api.db import Session
from ygg_api.errors import InvalidParam, ProblemError
from ygg_api.plugins import notify
from ygg_api.plugins.models import PluginEntry, PluginFile, PluginRemoval
from ygg_api.schema import ApiModel, Base64Bytes, byte_length

router = APIRouter(prefix="/plugins", tags=["plugins"])
admin_router = APIRouter(prefix="/admin/plugins", tags=["admin"])

PACKAGE = "urn:ygg:schema:plugin:package:1"
MAX_MANIFEST_BYTES = 16384
MAX_MODULE_BYTES = 4 * 2**20
"""A plugin is one ES module of at most 4 MiB (the catalog keeps it in the database)."""
MAX_ERRORS = 20
MAX_FILES = 32
MAX_FILE_BYTES = 2**20
"""A package's other files: at most 32, of 1 MiB each and 8 MiB in all (contracts 1.52.0)."""
MAX_FILES_BYTES = 8 * 2**20
MAX_MESSAGES = 2000
MAX_MESSAGE_LENGTH = 4000

ManifestBytes = Annotated[Base64Bytes, byte_length(1, MAX_MANIFEST_BYTES)]
ModuleBytes = Annotated[Base64Bytes, byte_length(1, MAX_MODULE_BYTES)]
FileBytes = Annotated[Base64Bytes, byte_length(1, MAX_FILE_BYTES)]

CONTENT_TYPES = {
    "json": "application/json",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "svg": "image/svg+xml",
}
"""The media type of each extension a package file may have."""

SVG_REFUSED = re.compile(
    rb"<\s*(script|foreignobject)\b|<!ENTITY|\bon[a-z]+\s*=|[\"'=\s]\s*javascript\s*:",
    re.IGNORECASE,
)
"""What an SVG of a package must not hold: scripts, foreign objects (HTML), event handlers,
`javascript:` links and entity declarations. None of them would run in an `<img>`; refusing them
keeps a package's images pictures, whatever opens them."""

ADD = audit.AuditAction.PLUGIN_ADD
ENABLE = audit.AuditAction.PLUGIN_ENABLE
DISABLE = audit.AuditAction.PLUGIN_DISABLE
REMOVE = audit.AuditAction.PLUGIN_REMOVE

MODULE_HEADERS = {
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
}
"""An entry's module never changes (a new version is a new entry), so browsers keep it; it is a
script of this origin only, whatever proxy serves it."""

FILE_HEADERS = {
    **MODULE_HEADERS,
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
}
"""A package file is a resource, never a page: opened by itself (an SVG), it runs nothing."""


class InstalledFile(ApiModel):
    """A file of an enabled plugin's package."""

    name: str
    kind: Literal["messages", "image"]
    """A message catalog (`.json`) or an image."""
    integrity: str
    """Its Subresource Integrity, which the web app fetches it with."""
    url: str
    """Where it is served, on this origin."""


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
    files: list[InstalledFile]
    """The package's message catalogs and images (contracts 1.52.0), by name."""
    messages: dict[str, str]
    """The message catalog of each language: a language tag and a file name of `files`."""


class AdminPluginFile(ApiModel):
    """A file of a package, as superadmins see it."""

    name: str
    content_type: str
    size: int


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
    files: list[AdminPluginFile]
    """The package's other files, by name."""
    enabled_at: datetime | None
    created_by: uuid.UUID | None
    """The superadmin who added it; null once that account is deleted."""
    created_by_email: str | None
    created_at: datetime
    updated_at: datetime


class PluginFileIn(ApiModel):
    """A file of a package beside its module, by its name in the manifest's `files`."""

    name: str = Field(max_length=100)
    bytes: FileBytes
    """The file's exact bytes."""


class PluginIn(ApiModel):
    """A plugin package: the manifest file's bytes, the module's exact bytes and the exact bytes
    of each file the manifest lists beside it."""

    manifest_bytes: ManifestBytes
    module_bytes: ModuleBytes
    files: list[PluginFileIn] = Field(default_factory=list, max_length=MAX_FILES)


def module_url(entry_id: uuid.UUID) -> str:
    return f"/v1/plugins/{entry_id}/module.js"


def file_url(entry_id: uuid.UUID, name: str) -> str:
    return f"/v1/plugins/{entry_id}/files/{name}"


def extension(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower()


def integrity_of(module: bytes) -> str:
    """The Subresource Integrity of ``module``: `sha384-` and its base64 SHA-384."""
    return "sha384-" + base64.b64encode(hashlib.sha384(module).digest()).decode("ascii")


def _invalid(detail: str, problems: list[InvalidParam], slug: str = "plugin-invalid") -> NoReturn:
    raise ProblemError(422, slug, detail, errors=problems[:MAX_ERRORS])


def _message_problems(name: str, data: bytes, package_id: str) -> list[InvalidParam]:
    """What is wrong with message catalog ``name``: a JSON object of at most `MAX_MESSAGES`
    messages whose IDs lie under the package's ID and whose texts are strings."""
    at = f"/body/files/{name}"
    try:
        catalog = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        return [InvalidParam(pointer=at, detail=str(exc), code="json")]
    if not isinstance(catalog, dict):
        return [InvalidParam(pointer=at, detail="Not an object.", code="type")]
    if len(catalog) > MAX_MESSAGES:
        return [InvalidParam(pointer=at, detail=f"More than {MAX_MESSAGES}.", code="messages")]
    problems: list[InvalidParam] = []
    for key, text in catalog.items():
        if not key.startswith(package_id + ".") or len(key) > 200:
            problems.append(
                InvalidParam(
                    pointer=f"{at}/{key}",
                    detail=f"Message IDs start with {package_id} and a dot.",
                    code="plugin-namespace",
                )
            )
        elif not isinstance(text, str) or len(text) > MAX_MESSAGE_LENGTH:
            problems.append(
                InvalidParam(
                    pointer=f"{at}/{key}",
                    detail=f"A message is a string of at most {MAX_MESSAGE_LENGTH} characters.",
                    code="type",
                )
            )
    return problems


def _image_problem(name: str, data: bytes) -> InvalidParam | None:
    """Why image ``name`` is not of the type its extension says (or, for an SVG, holds what
    a picture needs not)."""
    kind = extension(name)
    if kind == "png":
        fits = data.startswith(b"\x89PNG\r\n\x1a\n")
    elif kind in ("jpg", "jpeg"):
        fits = data.startswith(b"\xff\xd8\xff")
    elif kind == "webp":
        fits = data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    else:
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            fits = False
        else:
            fits = re.search(r"<svg[\s>]", text) is not None
        if fits and SVG_REFUSED.search(data):
            return InvalidParam(
                pointer=f"/body/files/{name}",
                detail="An SVG holds no scripts, event handlers, foreign objects or entities.",
                code="svg",
            )
    if fits:
        return None
    return InvalidParam(
        pointer=f"/body/files/{name}",
        detail=f"The bytes are not a {kind.upper()} image.",
        code="image",
    )


def parse_files(manifest: dict[str, Any], files: list[PluginFileIn]) -> dict[str, bytes]:
    """The files of the package by name, checked against the manifest (422 otherwise): exactly
    the listed ones, each matching its integrity and its type, message catalogs well formed."""
    listed: dict[str, str] = {}
    for index, item in enumerate(manifest.get("files", [])):
        if item["name"] in listed:
            _invalid(
                "The package manifest lists a file twice.",
                [
                    InvalidParam(
                        pointer=f"/body/manifestBytes/files/{index}/name",
                        detail=f"{item['name']} is listed twice.",
                        code="duplicate",
                    )
                ],
            )
        listed[item["name"]] = item["integrity"]
    catalogs = set(manifest.get("messages", {}).values())
    unlisted = sorted(catalogs - listed.keys())
    unnamed = sorted(name for name in listed if extension(name) == "json" and name not in catalogs)
    if unlisted or unnamed:
        _invalid(
            "The package's message catalogs and its JSON files differ.",
            [
                InvalidParam(
                    pointer="/body/manifestBytes/messages",
                    detail=f"{name} is not in files.",
                    code="files",
                )
                for name in unlisted
            ]
            + [
                InvalidParam(
                    pointer="/body/manifestBytes/files",
                    detail=f"{name} is no language's catalog.",
                    code="files",
                )
                for name in unnamed
            ],
        )
    given: dict[str, bytes] = {}
    for item in files:
        if item.name in given:
            _invalid(
                "A file was sent twice.",
                [InvalidParam(pointer="/body/files", detail=item.name, code="duplicate")],
            )
        given[item.name] = item.bytes
    if given.keys() != listed.keys():
        missing = sorted(listed.keys() - given.keys())
        extra = sorted(given.keys() - listed.keys())
        _invalid(
            "The files sent are not those the package manifest lists.",
            [
                InvalidParam(pointer="/body/files", detail=f"{name} is missing.", code="missing")
                for name in missing
            ]
            + [
                InvalidParam(pointer="/body/files", detail=f"{name} is not listed.", code="extra")
                for name in extra
            ],
        )
    if sum(len(data) for data in given.values()) > MAX_FILES_BYTES:
        _invalid(
            "The package's files are too large.",
            [
                InvalidParam(
                    pointer="/body/files", detail=f"More than {MAX_FILES_BYTES} bytes.", code="size"
                )
            ],
        )
    problems: list[InvalidParam] = []
    for name, data in given.items():
        if extension(name) == "json":
            problems += _message_problems(name, data, manifest["id"])
        elif problem := _image_problem(name, data):
            problems.append(problem)
    if problems:
        _invalid("A file of the package does not pass validation.", problems)
    if mismatched := [name for name, data in given.items() if integrity_of(data) != listed[name]]:
        _invalid(
            "A file does not match the manifest's integrity.",
            [
                InvalidParam(
                    pointer=f"/body/files/{name}",
                    detail="The SHA-384 of the file differs.",
                    code="integrity",
                )
                for name in mismatched
            ],
            "plugin-integrity",
        )
    return given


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
    files: list[dict[str, str]] = row.manifest.get("files", [])
    return InstalledPlugin(
        id=row.id,
        plugin_id=row.plugin_id,
        version=row.version,
        name=row.manifest["name"],
        api_version=row.manifest["apiVersion"],
        provides=row.manifest["provides"],
        integrity=row.integrity,
        url=module_url(row.id),
        files=[
            InstalledFile(
                name=item["name"],
                kind="messages" if extension(item["name"]) == "json" else "image",
                integrity=item["integrity"],
                url=file_url(row.id, item["name"]),
            )
            for item in sorted(files, key=lambda item: item["name"])
        ],
        messages=row.manifest.get("messages", {}),
    )


async def _admin_out(db: AsyncSession, row: PluginEntry) -> AdminPluginEntry:
    email = None
    if row.created_by is not None:
        email = await db.scalar(select(User.email).where(User.id == row.created_by))
    files = await db.execute(
        select(PluginFile.name, PluginFile.content_type, PluginFile.size)
        .where(PluginFile.entry_id == row.id)
        .order_by(PluginFile.name)
    )
    return AdminPluginEntry(
        id=row.id,
        plugin_id=row.plugin_id,
        version=row.version,
        manifest=row.manifest,
        integrity=row.integrity,
        module_size=row.module_size,
        url=module_url(row.id),
        files=[
            AdminPluginFile(name=name, content_type=content_type, size=size)
            for name, content_type, size in files
        ],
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


@router.get(
    "/{entry_id}/files/{name}",
    response_class=Response,
    responses={
        200: {"content": {media: {} for media in sorted(set(CONTENT_TYPES.values()))}},
    },
)
async def get_file(entry_id: uuid.UUID, name: str, db: Session) -> Response:
    """A file of an enabled plugin's package, exactly as added: a message catalog or an image
    (404 for disabled and unknown ones). Served as a resource, never a page: `nosniff` and a
    sandboxing policy, so an SVG opened by itself runs nothing."""
    found = await db.execute(
        select(PluginFile.data, PluginFile.content_type)
        .join(PluginEntry, PluginEntry.id == PluginFile.entry_id)
        .where(
            PluginFile.entry_id == entry_id,
            PluginFile.name == name,
            PluginEntry.enabled_at.is_not(None),
        )
    )
    row = found.first()
    if row is None:
        raise ProblemError(404, "not-found", "No such file.")
    data, content_type = row
    media = f"{content_type}; charset=utf-8" if content_type == "application/json" else content_type
    return Response(content=data, media_type=media, headers=FILE_HEADERS)


# --- Superadmins ------------------------------------------------------------------------------


@admin_router.get("")
async def list_plugins(_: Superadmin, db: Session) -> list[AdminPluginEntry]:
    """Every entry, newest first."""
    rows = await db.scalars(
        select(PluginEntry).order_by(PluginEntry.created_at.desc(), PluginEntry.id.desc())
    )
    return [await _admin_out(db, row) for row in rows]


class RemovedPlugin(ApiModel):
    """A removed catalog entry, as its removal record keeps it."""

    entry_id: uuid.UUID
    """The removed entry's ID: the object of its `plugin.*` audit events."""
    plugin_id: str
    version: str
    integrity: str
    added_at: datetime
    removed_at: datetime
    removed_by: uuid.UUID | None


@admin_router.get("/removed")
async def list_removed_plugins(_: Superadmin, db: Session) -> list[RemovedPlugin]:
    """Removed entries, newest removal first: what the audit chain's `plugin.*` events named."""
    rows = await db.scalars(
        select(PluginRemoval).order_by(
            PluginRemoval.removed_at.desc(), PluginRemoval.entry_id.desc()
        )
    )
    return [RemovedPlugin.model_validate(row, from_attributes=True) for row in rows]


@admin_router.post("", status_code=201)
async def add_plugin(body: PluginIn, auth: Superadmin, db: Session) -> AdminPluginEntry:
    """Add a plugin package, disabled. The manifest must pass its schema and rules (422
    `plugin-invalid`), the files be exactly those it lists, well formed, and the module and
    each file match their integrity (422 `plugin-integrity`); one entry per package ID and
    version (409 `plugin-duplicate`)."""
    manifest = parse_package(body.manifest_bytes, body.module_bytes)
    files = parse_files(manifest, body.files)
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
    db.add_all(
        PluginFile(
            entry_id=row.id,
            name=name,
            content_type=CONTENT_TYPES[extension(name)],
            data=data,
            size=len(data),
            integrity=integrity_of(data),
        )
        for name, data in files.items()
    )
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
        await jobs.defer(db, notify.notify_enabled, entry_id=str(row.id))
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
    """Remove a disabled entry, its module and its files (409 `plugin-enabled` while it is
    enabled). What it was (package, version, integrity) stays as a removal record, which the
    `plugin.remove` audit event names (`GET …/removed`)."""
    row = await _locked(db, entry_id)
    if row.enabled_at is not None:
        raise ProblemError(409, "plugin-enabled", "Disable the plugin before removing it.")
    db.add(
        PluginRemoval(
            entry_id=row.id,
            plugin_id=row.plugin_id,
            version=row.version,
            integrity=row.integrity,
            added_at=row.created_at,
            removed_by=auth.user.id,
        )
    )
    await db.execute(delete(PluginFile).where(PluginFile.entry_id == entry_id))
    await db.delete(row)
    await audit.append(db, REMOVE, actor_id=auth.user.id, object_id=entry_id, instance=True)
    await db.commit()
