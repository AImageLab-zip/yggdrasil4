"""The installation's plugin catalog (WP-103), against the compose services."""

import base64
import hashlib
import json
import uuid
from typing import Any

import httpx2
from conftest import SignIn
from test_projects import problem_type
from test_requests_users import instance_actions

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
        }
    ]
    served = await client.get(entry["url"])
    assert served.status_code == 200
    assert served.content == MODULE
    assert served.headers["content-type"] == "text/javascript; charset=utf-8"
    assert "immutable" in served.headers["cache-control"]
    assert served.headers["x-content-type-options"] == "nosniff"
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
