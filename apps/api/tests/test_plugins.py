"""The installation's plugin catalog, against the compose services."""

import base64
import hashlib
import json
import uuid
from typing import Any

import httpx2
from conftest import NewProject, SignIn
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_projects import problem_type
from test_requests_users import instance_actions, mail_to, run_mail_jobs

from ygg_api.plugins import notify

ADMIN = "/v1/admin/plugins"
MODULE = b"export default (host) => ({ annotationTypes: [] });\n"


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def integrity(module: bytes) -> str:
    return "sha384-" + base64.b64encode(hashlib.sha384(module).digest()).decode()


def manifest(module: bytes = MODULE, **fields: Any) -> dict[str, Any]:
    return {
        "id": "org.example.rating",
        "version": "1.0.0",
        "name": "Star rating",
        "apiVersion": "1.0.0",
        "module": "plugin.js",
        "integrity": integrity(module),
        "provides": {"annotationTypes": ["org.example.rating@1"]},
        **fields,
    }


async def add(
    superadmin: httpx2.AsyncClient, document: dict[str, Any] | None = None, module: bytes = MODULE
) -> httpx2.Response:
    text = json.dumps(document if document is not None else manifest(module)).encode()
    return await superadmin.post(
        ADMIN, json={"manifestBytes": b64(text), "moduleBytes": b64(module)}
    )


async def test_superadmins_add_enable_and_remove_plugins(
    superadmin: httpx2.AsyncClient, client: httpx2.AsyncClient, sign_in: SignIn
) -> None:
    me = (await superadmin.get("/v1/me")).json()
    response = await add(superadmin)
    assert response.status_code == 201, response.text
    entry = response.json()
    assert (entry["pluginId"], entry["version"]) == ("org.example.rating", "1.0.0")
    assert entry["manifest"] == manifest()
    assert entry["integrity"] == integrity(MODULE)
    assert entry["moduleSize"] == len(MODULE)
    assert entry["url"] == f"/v1/plugins/{entry['id']}/module.js"
    assert (entry["enabledAt"], entry["createdByEmail"]) == (None, me["email"])

    # Added disabled: nothing is listed or served.
    assert (await client.get("/v1/plugins")).json() == []
    assert (await client.get(entry["url"])).status_code == 404

    # One entry per package ID and version.
    again = await add(superadmin)
    assert (again.status_code, problem_type(again)) == (409, "plugin-duplicate")

    url = f"{ADMIN}/{entry['id']}"
    enabled = await superadmin.post(f"{url}/enable")
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["enabledAt"] is not None
    assert (await superadmin.post(f"{url}/enable")).json() == enabled.json()

    # Anyone lists enabled plugins and fetches their modules, before signing in too.
    listed = (await client.get("/v1/plugins")).json()
    assert listed == [
        {
            "id": entry["id"],
            "pluginId": "org.example.rating",
            "version": "1.0.0",
            "name": "Star rating",
            "apiVersion": "1.0.0",
            "provides": {"annotationTypes": ["org.example.rating@1"]},
            "integrity": integrity(MODULE),
            "url": entry["url"],
            "files": [],
            "messages": {},
        }
    ]
    served = await client.get(entry["url"])
    assert served.status_code == 200
    assert served.content == MODULE
    assert served.headers["content-type"] == "text/javascript; charset=utf-8"
    assert "immutable" in served.headers["cache-control"]
    assert served.headers["x-content-type-options"] == "nosniff"
    assert served.headers["cross-origin-resource-policy"] == "same-origin"
    member, _ = await sign_in()
    assert (await member.get(ADMIN)).status_code == 403

    # Enabling another version disables this one.
    newer_module = MODULE + b"// 1.1.0\n"
    newer = await add(superadmin, manifest(newer_module, version="1.1.0"), newer_module)
    assert newer.status_code == 201, newer.text
    assert (await superadmin.post(f"{ADMIN}/{newer.json()['id']}/enable")).status_code == 200
    assert [item["version"] for item in (await client.get("/v1/plugins")).json()] == ["1.1.0"]
    versions = {item["version"]: item["enabledAt"] for item in (await superadmin.get(ADMIN)).json()}
    assert versions["1.0.0"] is None and versions["1.1.0"] is not None

    # An enabled entry stays until it is disabled; a disabled one can be removed.
    newer_url = f"{ADMIN}/{newer.json()['id']}"
    busy = await superadmin.delete(newer_url)
    assert (busy.status_code, problem_type(busy)) == (409, "plugin-enabled")
    assert (await superadmin.post(f"{newer_url}/disable")).json()["enabledAt"] is None
    assert (await superadmin.post(f"{newer_url}/disable")).status_code == 200
    assert (await client.get("/v1/plugins")).json() == []
    assert (await superadmin.delete(newer_url)).status_code == 204
    gone = await superadmin.post(f"{newer_url}/enable")
    assert (gone.status_code, problem_type(gone)) == (404, "not-found")

    events = [
        event for event in await instance_actions(superadmin) if event[0].startswith("plugin.")
    ]
    assert events == [
        ("plugin.add", entry["id"]),
        ("plugin.enable", entry["id"]),
        ("plugin.add", newer.json()["id"]),
        ("plugin.disable", entry["id"]),
        ("plugin.enable", newer.json()["id"]),
        ("plugin.disable", newer.json()["id"]),
        ("plugin.remove", newer.json()["id"]),
    ]
    # What the removed entry was stays, for the audit chain's events.
    removed = (await superadmin.get(f"{ADMIN}/removed")).json()
    tombstone = next(item for item in removed if item["entryId"] == newer.json()["id"])
    assert (tombstone["pluginId"], tombstone["version"], tombstone["integrity"]) == (
        "org.example.rating",
        "1.1.0",
        integrity(newer_module),
    )
    assert tombstone["removedBy"] == me["id"]
    assert (await member.get(f"{ADMIN}/removed")).status_code == 403


async def test_packages_whose_refs_meet_cannot_both_be_enabled(
    superadmin: httpx2.AsyncClient,
) -> None:
    first = await add(superadmin)
    assert (await superadmin.post(f"{ADMIN}/{first.json()['id']}/enable")).status_code == 200
    module = MODULE + b"// org.example\n"
    nested = manifest(module, id="org.example")
    response = await add(superadmin, nested, module)
    assert response.status_code == 201, response.text
    clash = await superadmin.post(f"{ADMIN}/{response.json()['id']}/enable")
    assert (clash.status_code, problem_type(clash)) == (409, "plugin-conflict")


async def test_invalid_packages_are_refused(superadmin: httpx2.AsyncClient) -> None:
    async def refused(document: Any, module: bytes = MODULE) -> httpx2.Response:
        text = document if isinstance(document, bytes) else json.dumps(document).encode()
        response = await superadmin.post(
            ADMIN, json={"manifestBytes": b64(text), "moduleBytes": b64(module)}
        )
        assert response.status_code == 422, response.text
        return response

    not_json = await refused(b"{not json")
    assert problem_type(not_json) == "plugin-invalid"
    assert problem_type(await refused(b"[]")) == "plugin-invalid"
    reserved = await refused(manifest(id="ygg.rating"))
    assert reserved.json()["errors"][0]["pointer"] == "/body/manifestBytes/id"
    outside = await refused(
        manifest(provides={"annotationTypes": ["org.example.rating@1", "org.other.type@1"]})
    )
    assert problem_type(outside) == "plugin-invalid"
    assert outside.json()["errors"] == [
        {
            "pointer": "/body/manifestBytes/provides/annotationTypes/1",
            "detail": "org.other.type@1 is outside the package's namespace org.example.rating.",
            "code": "plugin-namespace",
        }
    ]
    tampered = await refused(manifest(), MODULE + b" ")
    assert problem_type(tampered) == "plugin-integrity"
    binary = b"\xff\xfe"
    assert problem_type(await refused(manifest(binary), binary)) == "plugin-invalid"
    missing = await superadmin.post(f"{ADMIN}/{uuid.uuid7()}/disable")
    assert (missing.status_code, problem_type(missing)) == (404, "not-found")


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 24
SVG = (
    b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>'
)
EN = json.dumps({"org.example.rating.name": "Star rating"}).encode()
IT = json.dumps({"org.example.rating.name": "Valutazione a stelle"}).encode()


def with_files(files: dict[str, bytes], **fields: Any) -> dict[str, Any]:
    return manifest(
        files=[{"name": name, "integrity": integrity(data)} for name, data in files.items()],
        **fields,
    )


async def add_files(
    superadmin: httpx2.AsyncClient, document: dict[str, Any], files: dict[str, bytes]
) -> httpx2.Response:
    return await superadmin.post(
        ADMIN,
        json={
            "manifestBytes": b64(json.dumps(document).encode()),
            "moduleBytes": b64(MODULE),
            "files": [{"name": name, "bytes": b64(data)} for name, data in files.items()],
        },
    )


async def test_packages_carry_message_catalogs_and_images(
    superadmin: httpx2.AsyncClient, client: httpx2.AsyncClient
) -> None:
    files = {"messages.en.json": EN, "messages.it.json": IT, "stars.png": PNG, "chart.svg": SVG}
    document = with_files(files, messages={"en": "messages.en.json", "it": "messages.it.json"})
    response = await add_files(superadmin, document, files)
    assert response.status_code == 201, response.text
    entry = response.json()
    assert entry["files"] == [
        {"name": "chart.svg", "contentType": "image/svg+xml", "size": len(SVG)},
        {"name": "messages.en.json", "contentType": "application/json", "size": len(EN)},
        {"name": "messages.it.json", "contentType": "application/json", "size": len(IT)},
        {"name": "stars.png", "contentType": "image/png", "size": len(PNG)},
    ]
    url = f"/v1/plugins/{entry['id']}/files/stars.png"
    # Disabled: nothing is served.
    assert (await client.get(url)).status_code == 404
    assert (await superadmin.post(f"{ADMIN}/{entry['id']}/enable")).status_code == 200

    [listed] = (await client.get("/v1/plugins")).json()
    assert listed["messages"] == {"en": "messages.en.json", "it": "messages.it.json"}
    assert [(item["name"], item["kind"]) for item in listed["files"]] == [
        ("chart.svg", "image"),
        ("messages.en.json", "messages"),
        ("messages.it.json", "messages"),
        ("stars.png", "image"),
    ]
    assert all(item["integrity"] == integrity(files[item["name"]]) for item in listed["files"])

    png = await client.get(url)
    assert (png.status_code, png.content, png.headers["content-type"]) == (200, PNG, "image/png")
    assert "immutable" in png.headers["cache-control"]
    svg = await client.get(f"/v1/plugins/{entry['id']}/files/chart.svg")
    assert svg.headers["content-type"] == "image/svg+xml"
    # Opened by itself, an SVG runs nothing on this origin.
    assert "sandbox" in svg.headers["content-security-policy"]
    assert svg.headers["x-content-type-options"] == "nosniff"
    catalog = await client.get(f"/v1/plugins/{entry['id']}/files/messages.it.json")
    assert catalog.json() == {"org.example.rating.name": "Valutazione a stelle"}
    assert (await client.get(f"/v1/plugins/{entry['id']}/files/other.png")).status_code == 404

    # Removing the entry removes its files.
    assert (await superadmin.post(f"{ADMIN}/{entry['id']}/disable")).status_code == 200
    assert (await superadmin.delete(f"{ADMIN}/{entry['id']}")).status_code == 204


async def test_package_files_are_checked(superadmin: httpx2.AsyncClient) -> None:
    async def refused(
        document: dict[str, Any], files: dict[str, bytes], slug: str = "plugin-invalid"
    ) -> list[dict[str, str]]:
        response = await add_files(superadmin, document, files)
        assert (response.status_code, problem_type(response)) == (422, slug), response.text
        errors: list[dict[str, str]] = response.json()["errors"]
        return errors

    # Exactly the listed files.
    listed = with_files({"stars.png": PNG})
    assert (await refused(listed, {}))[0]["code"] == "missing"
    assert (await refused(listed, {"stars.png": PNG, "more.png": PNG}))[0]["code"] == "extra"
    # Each matching its integrity and its type.
    assert (await refused(listed, {"stars.png": PNG + b"!"}, "plugin-integrity"))[0][
        "pointer"
    ] == "/body/files/stars.png"
    jpeg = with_files({"stars.jpg": PNG})
    assert (await refused(jpeg, {"stars.jpg": PNG}))[0]["code"] == "image"
    script = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    handler = b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'
    link = b'<svg xmlns="http://www.w3.org/2000/svg"><a href=" JavaScript:alert(1)"><text/></a></svg>'
    for svg in (script, handler, link):
        assert (await refused(with_files({"x.svg": svg}), {"x.svg": svg}))[0]["code"] == "svg"
    # Message catalogs: named by `messages`, objects of strings under the package's ID.
    unnamed = with_files({"messages.en.json": EN})
    assert (await refused(unnamed, {"messages.en.json": EN}))[0]["code"] == "files"
    unlisted = manifest(messages={"en": "messages.en.json"})
    assert (await refused(unlisted, {}))[0]["code"] == "files"
    outside = json.dumps({"org.other.name": "Other"}).encode()
    named = with_files({"messages.en.json": outside}, messages={"en": "messages.en.json"})
    assert (await refused(named, {"messages.en.json": outside}))[0]["code"] == "plugin-namespace"
    numbers = json.dumps({"org.example.rating.count": 3}).encode()
    named = with_files({"messages.en.json": numbers}, messages={"en": "messages.en.json"})
    assert (await refused(named, {"messages.en.json": numbers}))[0]["code"] == "type"


async def test_project_admins_are_emailed_when_a_plugin_is_enabled(
    superadmin: httpx2.AsyncClient,
    new_project: NewProject,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    project = await new_project()
    admin_email = (await project.admin.get("/v1/me")).json()["email"]
    module = MODULE + b"// notice\n"
    version = f"7.{uuid.uuid4().int % 100000}.0"
    added = await add(superadmin, manifest(module, version=version, author="Example Lab"), module)
    assert added.status_code == 201, added.text
    url = f"{ADMIN}/{added.json()['id']}"
    assert (await superadmin.post(f"{url}/enable")).status_code == 200
    await mail_to(admin_email)
    await run_mail_jobs(sessionmaker, notify.NOTIFY_TASK, notify.SEND_TASK)
    messages = await mail_to(admin_email)
    assert [m["Subject"] for m in messages] == ["New plugin: Star rating"]
    assert version in messages[0]["Text"] and "Example Lab" in messages[0]["Text"]
    assert "integrity" not in messages[0]["Text"].lower()
    assert (await superadmin.post(f"{url}/disable")).status_code == 200
