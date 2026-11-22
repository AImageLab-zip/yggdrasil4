"""The data hierarchy and encrypted storage, against the compose Postgres and RustFS."""

import asyncio
import hashlib
import os
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
import pytest
from conftest import NewProject, SignIn
from fastapi import FastAPI
from signing import b64
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_manifests import REPOSITORY, publication
from test_members import Keyring, Member
from test_projects import problem_type

from ygg_api.auth.sessions import get_app_settings
from ygg_api.data.assets import is_container_length
from ygg_api.data.models import Asset
from ygg_api.projects.models import Membership, Project
from ygg_api.settings import Settings
from ygg_api.storage import Storage
from yggdrasil_processor.crypto import CHUNK_SIZE, HEADER_BYTES, TAG_BYTES

MIB = 2**20
SEED = (REPOSITORY / "scripts/seed/manifest.json").read_text(encoding="utf-8")
"""The seed's manifest: modality entries `ct`, `mri` (`ygg.volume@1`) and `photo`."""
RECEIPT = {
    "profile": {"id": "ps3.15-basic", "version": 1},
    "options": ["retain-patient-chars"],
    "tool": {"name": "@yggdrasil/deid", "version": "1.0.0"},
    "standard": {"name": "DICOM", "edition": "2026c"},
    "riskFlags": ["burned-in-annotation"],
}


def container_length(plaintext: int) -> int:
    return HEADER_BYTES + plaintext + max(1, -(-plaintext // CHUNK_SIZE)) * TAG_BYTES


def meta(epoch: int = 1, revision: int = 0) -> dict[str, Any]:
    return {"enc": b64(os.urandom(80)), "epoch": epoch, "revision": revision}


@dataclass
class Data:
    """An active project with two sites, seen through its creator (an admin)."""

    ring: Keyring
    sites: list[str]
    second_admin: Member

    @property
    def url(self) -> str:
        return self.ring.url

    @property
    def admin(self) -> httpx2.AsyncClient:
        return self.ring.admin

    async def post(
        self, path: str, body: dict[str, Any], http: httpx2.AsyncClient | None = None
    ) -> Any:
        response = await (http or self.admin).post(f"{self.url}{path}", json=body)
        assert response.status_code in (200, 201), response.text
        return response.json()

    async def patient(self, site: int = 0, http: httpx2.AsyncClient | None = None) -> str:
        body = {"id": str(uuid.uuid7()), "siteId": self.sites[site], "encMeta": meta()}
        return str((await self.post("/patients", body, http))["id"])

    async def series(self, site: int = 0, http: httpx2.AsyncClient | None = None) -> str:
        patient = await self.patient(site, http)
        study = await self.post(
            "/studies",
            {"id": str(uuid.uuid7()), "patientId": patient, "ordinal": 0, "encMeta": meta()},
            http,
        )
        series = await self.post(
            "/series",
            {
                "id": str(uuid.uuid7()),
                "studyId": study["id"],
                "modality": "ct",
                "plugin": "ygg.volume@1",
                "encMeta": meta(),
                "deidReceipt": RECEIPT,
            },
            http,
        )
        return str(series["id"])


@pytest.fixture
async def data(new_project: NewProject, sign_in: SignIn) -> Data:
    ring = Keyring(await new_project())
    await ring.rotate()
    second = await ring.join(sign_in, role="admin")
    assert (await ring.project())["status"] == "active"
    sites = []
    for name in ("Modena", "Bologna"):
        created = await ring.admin.post(f"{ring.url}/sites", json={"name": name})
        assert created.status_code == 201, created.text
        sites.append(created.json()["id"])
    published = await ring.admin.post(f"{ring.url}/manifests", json=publication(ring.setup, SEED))
    assert published.status_code == 201, published.text
    return Data(ring, sites, second)


def asset_body(series_id: str, content: bytes, **overrides: Any) -> dict[str, Any]:
    return {
        "id": str(uuid.uuid7()),
        "seriesId": series_id,
        "size": len(content),
        "sha256": b64(hashlib.sha256(content).digest()),
        "encMeta": meta(),
        **overrides,
    }


async def upload(slot: dict[str, Any], content: bytes) -> None:
    upload = slot["upload"]
    async with httpx2.AsyncClient() as http:
        if upload["method"] == "put":
            put = await http.put(upload["url"], content=content, headers=upload["headers"])
            assert put.status_code == 200, put.text
            return
        size = upload["partSize"]
        for part in upload["parts"]:
            start = (part["number"] - 1) * size
            put = await http.put(part["url"], content=content[start : start + size])
            assert put.status_code == 200, put.text


@pytest.fixture(scope="session", autouse=True)
async def _bucket_configured(storage: Storage, settings: Settings) -> None:
    await storage.bootstrap(settings.web_origins, settings.export_build_timeout_hours)


@pytest.fixture
def small_parts(app: FastAPI, settings: Settings) -> Iterator[Settings]:
    """Multipart from 6 MiB, in 5 MiB parts (the S3 minimum)."""
    changed = settings.model_copy(
        update={"upload_multipart_threshold_bytes": 6 * MIB, "upload_part_size_bytes": 5 * MIB}
    )
    app.dependency_overrides[get_app_settings] = lambda: changed
    yield changed
    app.dependency_overrides.pop(get_app_settings)


# --- Upload and download ----------------------------------------------------------------------


async def test_slot_put_complete_and_ranged_download(data: Data, storage: Storage) -> None:
    series = await data.series()
    content = os.urandom(container_length(150_000))
    body = asset_body(series, content)
    slots = await data.post("/assets", {"assets": [body]})
    [slot] = slots["slots"]
    assert slot["id"] == body["id"]
    assert slot["upload"]["method"] == "put"
    assert f"/p/{data.ring.setup.id}/a/{body['id']}" in slot["upload"]["url"]

    pending = (await data.admin.get(f"{data.url}/assets/{body['id']}")).json()
    assert (pending["state"], pending["size"]) == ("pending", len(content))
    early = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert (early.status_code, problem_type(early)) == (409, "upload-incomplete")

    await upload(slot, content)
    done = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert done.status_code == 200, done.text
    assert done.json()["state"] == "complete"
    assert done.json()["sha256"] == body["sha256"]
    again = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert again.json() == done.json()

    counted = (await data.admin.get(f"{data.url}/series/{series}")).json()
    assert (counted["assetCount"], counted["totalBytes"]) == (1, len(content))
    assert counted["deidReceipt"] == RECEIPT

    downloads = await data.post("/assets/downloads", {"ids": [body["id"]]})
    [download] = downloads["downloads"]
    first_chunk = HEADER_BYTES + CHUNK_SIZE + TAG_BYTES
    span = f"bytes={first_chunk}-{2 * first_chunk - HEADER_BYTES - 1}"
    async with httpx2.AsyncClient() as http:
        ranged = await http.get(download["url"], headers={"Range": span})
        whole = await http.get(download["url"])
    assert ranged.status_code == 206
    assert ranged.content == content[first_chunk : 2 * first_chunk - HEADER_BYTES]
    assert whole.content == content

    events = [e["action"] for e in (await data.admin.get(f"{data.url}/audit")).json()]
    assert events[-1] == "asset.upload"


async def test_multipart_upload(data: Data, small_parts: Settings) -> None:
    series = await data.series()
    content = os.urandom(container_length(10 * MIB))
    small = os.urandom(container_length(1000))
    big_body, small_body = asset_body(series, content), asset_body(series, small)
    slots = (await data.post("/assets", {"assets": [big_body, small_body]}))["slots"]
    big_slot, small_slot = slots
    assert small_slot["upload"]["method"] == "put"
    assert big_slot["upload"]["method"] == "multipart"
    assert big_slot["upload"]["partSize"] == 5 * MIB
    assert [p["number"] for p in big_slot["upload"]["parts"]] == [1, 2, 3]

    # Only the first part: not complete yet.
    async with httpx2.AsyncClient() as http:
        part = big_slot["upload"]["parts"][0]
        assert (await http.put(part["url"], content=content[: 5 * MIB])).status_code == 200
    early = await data.admin.post(f"{data.url}/assets/{big_body['id']}/complete")
    assert (early.status_code, problem_type(early)) == (409, "upload-incomplete")

    # Asking again re-issues URLs for the same upload.
    again = (await data.post("/assets", {"assets": [big_body]}))["slots"][0]
    assert again["upload"]["method"] == "multipart"
    await upload(again, content)
    done = await data.admin.post(f"{data.url}/assets/{big_body['id']}/complete")
    assert done.status_code == 200, done.text

    download = (await data.post("/assets/downloads", {"ids": [big_body["id"]]}))["downloads"][0]
    async with httpx2.AsyncClient() as http:
        fetched = await http.get(
            download["url"], headers={"Range": f"bytes={6 * MIB}-{6 * MIB + 9}"}
        )
    assert fetched.content == content[6 * MIB : 6 * MIB + 10]


async def test_multipart_with_too_many_bytes_is_aborted(
    data: Data,
    small_parts: Settings,
    storage: Storage,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    series = await data.series()
    content = os.urandom(container_length(7 * MIB))
    body = asset_body(series, content)
    slot = (await data.post("/assets", {"assets": [body]}))["slots"][0]
    # Part URLs sign their length; write past them, as storage that ignored the signed
    # length would let through: the last part is too long.
    key = f"p/{data.ring.setup.id}/a/{body['id']}"
    async with sessionmaker() as db:
        upload_id = await db.scalar(
            select(Asset.upload_id).where(Asset.id == uuid.UUID(body["id"]))
        )
    assert upload_id is not None
    for number, part in ((1, content[: 5 * MIB]), (2, content[5 * MIB :] + b"x" * 10)):
        await asyncio.to_thread(
            storage.client.upload_part,
            Bucket=storage.bucket,
            Key=key,
            UploadId=upload_id,
            PartNumber=number,
            Body=part,
        )
    refused = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert (refused.status_code, problem_type(refused)) == (422, "size-mismatch")

    # A new slot starts a new upload.
    retry = (await data.post("/assets", {"assets": [body]}))["slots"][0]
    assert retry["upload"]["parts"][0]["url"] != slot["upload"]["parts"][0]["url"]
    await upload(retry, content)
    done = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert done.status_code == 200, done.text


async def test_size_mismatch_is_rejected_and_the_object_deleted(
    data: Data, storage: Storage
) -> None:
    series = await data.series()
    content = os.urandom(container_length(5000))
    body = asset_body(series, content)
    await data.post("/assets", {"assets": [body]})
    # The PUT URL signs the length: write past it, as storage that ignored it would.
    key = f"p/{data.ring.setup.id}/a/{body['id']}"
    await asyncio.to_thread(
        storage.client.put_object, Bucket=storage.bucket, Key=key, Body=content[:-1]
    )
    refused = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert (refused.status_code, problem_type(refused)) == (422, "size-mismatch")
    assert await storage.head(key) is None
    assert (await data.admin.get(f"{data.url}/assets/{body['id']}")).json()["state"] == "pending"

    retry = (await data.post("/assets", {"assets": [body]}))["slots"][0]
    await upload(retry, content)
    done = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert done.status_code == 200, done.text
    counted = (await data.admin.get(f"{data.url}/series/{series}")).json()
    assert (counted["assetCount"], counted["totalBytes"]) == (1, len(content))


async def test_series_receipt_validation(data: Data) -> None:
    series = await data.series()
    study = (await data.admin.get(f"{data.url}/series/{series}")).json()["studyId"]
    body = {
        "id": str(uuid.uuid7()),
        "studyId": study,
        "modality": "ct",
        "plugin": "ygg.volume@1",
        "encMeta": meta(),
    }
    for receipt in (
        {**RECEIPT, "originalPatientId": "12345"},
        {**RECEIPT, "profile": {"id": "ps3.15-basic", "version": "2026c"}},
        {key: value for key, value in RECEIPT.items() if key != "riskFlags"},
        {**RECEIPT, "riskFlags": ["x" * 64] * 500},
        # Receipt 1.1: a pixel confirmation only beside a risk flag, from a known client.
        {**RECEIPT, "riskFlags": [], "pixelCheck": {"client": "web"}},
        {**RECEIPT, "riskFlags": ["burned-in-annotation"], "pixelCheck": {"client": "fax"}},
    ):
        created = await data.admin.post(f"{data.url}/series", json={**body, "deidReceipt": receipt})
        assert (created.status_code, problem_type(created)) == (422, "validation"), created.text
        assert created.json()["errors"][0]["pointer"] == "/body/deidReceipt"
        updated = await data.admin.patch(
            f"{data.url}/series/{series}", json={"deidReceipt": receipt}
        )
        assert (updated.status_code, problem_type(updated)) == (422, "validation")

    other = {**RECEIPT, "profile": {"id": "strip-metadata", "version": 1}, "options": []}
    del other["standard"]
    updated = await data.admin.patch(f"{data.url}/series/{series}", json={"deidReceipt": other})
    assert updated.status_code == 200, updated.text
    assert updated.json()["deidReceipt"] == other

    checked = {**RECEIPT, "riskFlags": ["burned-in-annotation"], "pixelCheck": {"client": "cli"}}
    updated = await data.admin.patch(f"{data.url}/series/{series}", json={"deidReceipt": checked})
    assert updated.status_code == 200, updated.text
    assert updated.json()["deidReceipt"] == checked


async def test_slot_validation(data: Data) -> None:
    series = await data.series()
    content = os.urandom(container_length(100))
    good = asset_body(series, content)

    async def refused(*assets: dict[str, Any]) -> httpx2.Response:
        response = await data.admin.post(f"{data.url}/assets", json={"assets": list(assets)})
        assert response.status_code >= 400, response.text
        return response

    # An empty chunk after a full one.
    bad_size = await refused(
        asset_body(series, content, size=container_length(CHUNK_SIZE) + TAG_BYTES)
    )
    assert (bad_size.status_code, problem_type(bad_size)) == (422, "invalid-size")
    assert bad_size.json()["errors"][0]["pointer"] == "/body/assets/0/size"
    duplicate = await refused(good, good)
    assert problem_type(duplicate) == "duplicate-id"
    unknown = await refused(asset_body(str(uuid.uuid7()), content))
    assert problem_type(unknown) == "unknown-series"
    not_v7 = await refused(asset_body(series, content, id=str(uuid.uuid4())))
    assert not_v7.status_code == 422
    stale = await refused(asset_body(series, content, encMeta=meta(epoch=2)))
    assert (stale.status_code, problem_type(stale)) == (409, "stale-epoch")
    sealed = await refused(asset_body(series, content, encMeta={**meta(), "keyMode": "sealed"}))
    assert sealed.status_code == 422

    created = await data.post("/assets", {"assets": [good]})
    assert len(created["slots"]) == 1
    other = await refused({**good, "size": container_length(200)})
    assert (other.status_code, problem_type(other)) == (409, "id-taken")


async def test_quota_is_checked_at_slot_time_and_completion(
    data: Data, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    series = await data.series()
    first, second = os.urandom(container_length(3000)), os.urandom(container_length(3000))

    async def set_quota(quota: int) -> None:
        async with sessionmaker() as db:
            await db.execute(
                update(Project)
                .where(Project.id == data.ring.setup.id)
                .values(quota_storage_bytes=quota)
            )
            await db.commit()

    await set_quota(len(first) + len(second) - 1)
    first_body = asset_body(series, first)
    slot = (await data.post("/assets", {"assets": [first_body]}))["slots"][0]
    # Pending assets count: the second does not fit beside the first.
    over = await data.admin.post(
        f"{data.url}/assets", json={"assets": [asset_body(series, second)]}
    )
    assert (over.status_code, problem_type(over)) == (409, "quota-exceeded")

    # The quota shrinks before completion.
    await upload(slot, first)
    await set_quota(len(first) - 1)
    late = await data.admin.post(f"{data.url}/assets/{first_body['id']}/complete")
    assert (late.status_code, problem_type(late)) == (409, "quota-exceeded")
    await set_quota(len(first))
    done = await data.admin.post(f"{data.url}/assets/{first_body['id']}/complete")
    assert done.status_code == 200, done.text

    # Deleted assets free their bytes.
    deleted = await data.admin.delete(f"{data.url}/assets/{first_body['id']}")
    assert deleted.status_code == 204
    assert (
        await data.admin.post(f"{data.url}/assets", json={"assets": [asset_body(series, first)]})
    ).status_code == 201
    counted = (await data.admin.get(f"{data.url}/series/{series}")).json()
    assert (counted["assetCount"], counted["totalBytes"]) == (0, 0)


async def test_downloads_need_complete_visible_assets(data: Data) -> None:
    series = await data.series()
    content = os.urandom(container_length(10))
    body = asset_body(series, content)
    await data.post("/assets", {"assets": [body]})
    pending = await data.admin.post(
        f"{data.url}/assets/downloads", json={"ids": [body["id"], str(uuid.uuid7())]}
    )
    assert (pending.status_code, problem_type(pending)) == (422, "unknown-asset")
    assert [e["pointer"] for e in pending.json()["errors"]] == ["/body/ids/0", "/body/ids/1"]


def test_container_lengths() -> None:
    sealed = CHUNK_SIZE + TAG_BYTES
    for plaintext in (0, 1, 65535, 65536, 65537, 3 * 65536, 196613):
        assert is_container_length(container_length(plaintext)), plaintext
    for size in (
        HEADER_BYTES + TAG_BYTES - 1,
        HEADER_BYTES + sealed + TAG_BYTES,  # An empty chunk after a full one.
        HEADER_BYTES + sealed + 3,
        HEADER_BYTES + 5,
    ):
        assert not is_container_length(size), size


# --- Status, epochs and sites -----------------------------------------------------------------


async def test_writes_need_an_active_project(new_project: NewProject) -> None:
    ring = Keyring(await new_project())
    await ring.rotate()
    site = (await ring.admin.post(f"{ring.url}/sites", json={"name": "Modena"})).json()["id"]
    body = {"id": str(uuid.uuid7()), "siteId": site, "encMeta": meta()}
    keyed = await ring.admin.post(f"{ring.url}/patients", json=body)
    assert (keyed.status_code, problem_type(keyed)) == (409, "project-status")


async def test_writes_need_the_current_epoch(data: Data) -> None:
    patient = {"id": str(uuid.uuid7()), "siteId": data.sites[0], "encMeta": meta(epoch=2)}
    stale = await data.admin.post(f"{data.url}/patients", json=patient)
    assert (stale.status_code, problem_type(stale)) == (409, "stale-epoch")

    patient_id = await data.patient()
    await data.ring.rotate()
    old = await data.admin.patch(
        f"{data.url}/patients/{patient_id}", json={"encMeta": meta(1, revision=1)}
    )
    assert (old.status_code, problem_type(old)) == (409, "stale-epoch")
    new = await data.admin.patch(
        f"{data.url}/patients/{patient_id}",
        json={"encMeta": meta(2, revision=1), "completion": {"forms": True}},
    )
    assert new.status_code == 200, new.text
    assert (new.json()["encMeta"]["epoch"], new.json()["completion"]) == (2, {"forms": True})


async def test_site_scoping(data: Data, sign_in: SignIn) -> None:
    uploader = await data.ring.join(sign_in, role="annotator")
    scoped = await data.admin.patch(
        f"{data.url}/members/{uploader.id}",
        json={"flags": {"canUpload": True}, "siteId": data.sites[1]},
    )
    assert scoped.status_code == 200, scoped.text
    http = uploader.http

    theirs = await data.series(site=1, http=http)
    mine = await data.series(site=0)
    other_patient = await data.patient(site=0)

    refused = await http.post(
        f"{data.url}/patients",
        json={"id": str(uuid.uuid7()), "siteId": data.sites[0], "encMeta": meta()},
    )
    assert (refused.status_code, problem_type(refused)) == (403, "site-scope")
    hidden = await http.get(f"{data.url}/patients/{other_patient}")
    assert hidden.status_code == 404
    study = await http.post(
        f"{data.url}/studies",
        json={"id": str(uuid.uuid7()), "patientId": other_patient, "ordinal": 0, "encMeta": meta()},
    )
    assert (study.status_code, problem_type(study)) == (422, "unknown-patient")
    slot = await http.post(
        f"{data.url}/assets",
        json={"assets": [asset_body(mine, os.urandom(container_length(1)))]},
    )
    assert (slot.status_code, problem_type(slot)) == (422, "unknown-series")
    assert (await http.delete(f"{data.url}/series/{mine}")).status_code == 404

    for kind in ("patients", "studies", "series"):
        seen = (await http.get(f"{data.url}/{kind}")).json()["items"]
        assert {row["siteId"] for row in seen} == {data.sites[1]}, kind
        everything = (await data.admin.get(f"{data.url}/{kind}")).json()["items"]
        assert {row["siteId"] for row in everything} == set(data.sites), kind
    assert [s["id"] for s in (await http.get(f"{data.url}/series")).json()["items"]] == [theirs]

    content = os.urandom(container_length(10))
    body = asset_body(mine, content)
    slot_ = (await data.post("/assets", {"assets": [body]}))["slots"][0]
    await upload(slot_, content)
    await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    denied = await http.post(f"{data.url}/assets/downloads", json={"ids": [body["id"]]})
    assert (denied.status_code, problem_type(denied)) == (422, "unknown-asset")
    assert (await http.get(f"{data.url}/assets")).json()["items"] == []

    # A viewer reads but cannot write.
    viewer = await data.ring.join(sign_in, role="viewer")
    assert (await viewer.http.get(f"{data.url}/series")).status_code == 200
    write = await viewer.http.post(
        f"{data.url}/patients",
        json={"id": str(uuid.uuid7()), "siteId": data.sites[0], "encMeta": meta()},
    )
    assert (write.status_code, problem_type(write)) == (403, "forbidden")


# --- Rows and lists ---------------------------------------------------------------------------


async def test_creates_are_idempotent(data: Data) -> None:
    body = {"id": str(uuid.uuid7()), "siteId": data.sites[0], "encMeta": meta()}
    first = await data.admin.post(f"{data.url}/patients", json=body)
    assert first.status_code == 201, first.text
    retry = await data.admin.post(f"{data.url}/patients", json=body)
    assert (retry.status_code, retry.json()) == (200, first.json())
    moved = await data.admin.post(f"{data.url}/patients", json={**body, "siteId": data.sites[1]})
    assert (moved.status_code, problem_type(moved)) == (409, "id-taken")
    unknown = await data.admin.post(
        f"{data.url}/patients", json={**body, "id": str(uuid.uuid7()), "siteId": str(uuid.uuid7())}
    )
    assert (unknown.status_code, problem_type(unknown)) == (422, "unknown-site")


async def test_updated_since_pagination_and_tombstones(data: Data) -> None:
    patients = [await data.patient() for _ in range(5)]

    async def all_pages(query: str, limit: int) -> list[dict[str, Any]]:
        items, cursor = [], None
        while True:
            suffix = f"&cursor={cursor}" if cursor else ""
            got = await data.admin.get(f"{data.url}/patients?limit={limit}{query}{suffix}")
            assert got.status_code == 200, got.text
            body = got.json()
            assert len(body["items"]) <= limit
            items += body["items"]
            if body["next"] is None:
                return items
            cursor = body["next"]

    listed = await all_pages("", 2)
    assert [row["id"] for row in listed] == patients

    since = listed[-1]["updatedAt"]
    await asyncio.sleep(0.01)
    changed = patients[1]
    await data.admin.patch(f"{data.url}/patients/{changed}", json={"completion": {"done": True}})
    deleted = patients[2]
    assert (await data.admin.delete(f"{data.url}/patients/{deleted}")).status_code == 204
    added = await data.patient()

    query = "&updatedSince=" + since.replace("+", "%2B")
    recent = await all_pages(query, 1)
    # The last listed row itself (at `since`), then the changes in order.
    assert [row["id"] for row in recent] == [patients[4], changed, deleted, added]
    tombstone = next(row for row in recent if row["id"] == deleted)
    assert tombstone["deletedAt"] is not None
    assert deleted not in [row["id"] for row in await all_pages("", 10)]
    assert (await data.admin.get(f"{data.url}/patients/{deleted}")).status_code == 404

    bad = await data.admin.get(f"{data.url}/patients?cursor=nonsense")
    assert (bad.status_code, problem_type(bad)) == (422, "invalid-cursor")


async def test_deleting_a_patient_tombstones_everything_below(data: Data) -> None:
    series = await data.series()
    content = os.urandom(container_length(10))
    body = asset_body(series, content)
    slot = (await data.post("/assets", {"assets": [body]}))["slots"][0]
    await upload(slot, content)
    await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    study = (await data.admin.get(f"{data.url}/series/{series}")).json()["studyId"]
    patient = (await data.admin.get(f"{data.url}/studies/{study}")).json()["patientId"]

    assert (await data.admin.delete(f"{data.url}/patients/{patient}")).status_code == 204
    # Inside the sync horizon (90-day tombstone retention by default).
    since = (datetime.now(UTC) - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    for kind, row_id in (("studies", study), ("series", series), ("assets", body["id"])):
        assert (await data.admin.get(f"{data.url}/{kind}/{row_id}")).status_code == 404
        listed = await data.admin.get(f"{data.url}/{kind}?updatedSince={since}")
        [row] = [r for r in listed.json()["items"] if r["id"] == row_id]
        assert row["deletedAt"] is not None, kind
    gone = await data.admin.post(f"{data.url}/assets/downloads", json={"ids": [body["id"]]})
    assert gone.status_code == 422
    actions = [e["action"] for e in (await data.admin.get(f"{data.url}/audit")).json()]
    assert actions[-1] == "patient.delete"


async def test_children_filter_by_parent(data: Data) -> None:
    first, second = await data.series(), await data.series()
    study = (await data.admin.get(f"{data.url}/series/{first}")).json()["studyId"]
    only = (await data.admin.get(f"{data.url}/series?studyId={study}")).json()["items"]
    assert [row["id"] for row in only] == [first]
    assert second not in [row["id"] for row in only]


async def test_members_never_write_sealed_metadata(data: Data) -> None:
    """Review finding M2: a `sealed` key on a member-written row would let whoever holds only the
    epoch public key (the operator) forge its metadata; members derive (specs/ygg1 §2.3)."""
    sealed = {**meta(), "keyMode": "sealed", "sealedKey": b64(os.urandom(80))}
    patient = await data.admin.post(
        f"{data.url}/patients",
        json={"id": str(uuid.uuid7()), "siteId": data.sites[0], "encMeta": sealed},
    )
    assert (patient.status_code, problem_type(patient)) == (422, "invalid-key-mode")
    assert patient.json()["errors"][0]["pointer"] == "/body/encMeta/keyMode"
    patient_id = await data.patient()
    study = await data.admin.post(
        f"{data.url}/studies",
        json={"id": str(uuid.uuid7()), "patientId": patient_id, "ordinal": 0, "encMeta": sealed},
    )
    assert (study.status_code, problem_type(study)) == (422, "invalid-key-mode")
    series_id = await data.series()
    for path in (f"/patients/{patient_id}", f"/series/{series_id}"):
        update = await data.admin.patch(
            f"{data.url}{path}", json={"encMeta": {**sealed, "revision": 1}}
        )
        assert (update.status_code, problem_type(update)) == (422, "invalid-key-mode"), path
    asset = await data.admin.post(
        f"{data.url}/assets",
        json={
            "assets": [
                asset_body(
                    series_id, os.urandom(container_length(100)), encMeta={**sealed, "revision": 0}
                )
            ]
        },
    )
    assert (asset.status_code, problem_type(asset)) == (422, "invalid-key-mode")
    assert asset.json()["errors"][0]["pointer"] == "/body/assets/0/encMeta/keyMode"
    derived = await data.post(
        "/patients", {"id": str(uuid.uuid7()), "siteId": data.sites[0], "encMeta": meta()}
    )
    assert (derived["encMeta"]["keyMode"], derived["encMeta"]["sealedKey"]) == ("derived", None)


async def test_metadata_revisions(data: Data) -> None:
    """YGG1 1.1 binds `enc_meta` to a per-row revision the server stores and advances by one."""
    first = {"id": str(uuid.uuid7()), "siteId": data.sites[0], "encMeta": meta(revision=1)}
    refused = await data.admin.post(f"{data.url}/patients", json=first)
    assert (refused.status_code, problem_type(refused)) == (409, "stale-revision")
    assert refused.json()["errors"][0]["pointer"] == "/body/encMeta/revision"
    patient = await data.post(
        "/patients", {"id": str(uuid.uuid7()), "siteId": data.sites[0], "encMeta": meta()}
    )
    assert patient["encMeta"]["revision"] == 0
    url = f"{data.url}/patients/{patient['id']}"

    async def update(body: dict[str, Any]) -> httpx2.Response:
        return await data.admin.patch(url, json={"encMeta": body})

    stale = await update(meta(revision=0))
    assert (stale.status_code, problem_type(stale)) == (409, "stale-revision")
    skipped = await update(meta(revision=2))
    assert (skipped.status_code, problem_type(skipped)) == (409, "stale-revision")
    second = meta(revision=1)
    done = await update(second)
    assert done.status_code == 200, done.text
    assert (done.json()["encMeta"]["revision"], done.json()["encMeta"]["enc"]) == (1, second["enc"])
    # A retry whose answer was lost: the same bytes at the same revision change nothing.
    again = await update(second)
    assert again.status_code == 200, again.text
    assert again.json()["encMeta"]["revision"] == 1
    # Other bytes at the stored revision lost a race: 409.
    lost = await update(meta(revision=1))
    assert (lost.status_code, problem_type(lost)) == (409, "stale-revision")
    assert (await update(meta(revision=2))).status_code == 200
    listed = (await data.admin.get(f"{data.url}/patients")).json()["items"]
    assert next(row for row in listed if row["id"] == patient["id"])["encMeta"]["revision"] == 2

    series_id = await data.series()
    asset = await data.admin.post(
        f"{data.url}/assets",
        json={
            "assets": [
                asset_body(series_id, os.urandom(container_length(100)), encMeta=meta(revision=1))
            ]
        },
    )
    assert (asset.status_code, problem_type(asset)) == (409, "stale-revision")
    assert asset.json()["errors"][0]["pointer"] == "/body/assets/0/encMeta/revision"


# --- Project secrets --------------------------------------------------------------------------


async def test_project_secrets(
    data: Data, sign_in: SignIn, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    value = {"enc": b64(os.urandom(64)), "id": str(uuid.uuid7()), "epoch": 1}
    created = await data.admin.put(f"{data.url}/secrets/deid-uid", json=value)
    assert created.status_code == 201, created.text
    assert created.json()["value"] == value
    replaced = await data.admin.put(
        f"{data.url}/secrets/deid-uid", json={**value, "enc": b64(os.urandom(64))}
    )
    assert replaced.status_code == 200
    stale = await data.admin.put(f"{data.url}/secrets/other", json={**value, "epoch": 2})
    assert (stale.status_code, problem_type(stale)) == (409, "stale-epoch")
    bad_name = await data.admin.put(f"{data.url}/secrets/Bad_Name", json=value)
    assert bad_name.status_code == 422

    # Admins and uploaders read them (an upload needs the de-identification key); other
    # members do not.
    viewer = await data.ring.join(sign_in, role="viewer")
    refused = await viewer.http.get(f"{data.url}/secrets")
    assert (refused.status_code, problem_type(refused)) == (403, "forbidden")
    write = await viewer.http.put(f"{data.url}/secrets/deid-uid", json=value)
    assert write.status_code == 403
    uploader = await data.ring.join(sign_in, role="annotator")
    assert (await uploader.http.get(f"{data.url}/secrets")).status_code == 403
    async with sessionmaker() as db:
        await db.execute(
            update(Membership)
            .where(Membership.project_id == data.ring.setup.id, Membership.user_id == uploader.id)
            .values(can_upload=True)
        )
        await db.commit()
    listed = (await uploader.http.get(f"{data.url}/secrets")).json()
    assert [s["name"] for s in listed] == ["deid-uid"]


async def test_concurrent_secret_creations_keep_the_first(data: Data, sign_in: SignIn) -> None:
    """Two admins creating `deid-uid` at once get one 201 and one 409; the stored secret
    is the one that got 201, and a later create does not replace it."""
    other = await data.ring.join(sign_in, role="admin")
    url = f"{data.url}/secrets/deid-uid"
    mine = {"enc": b64(os.urandom(64)), "id": str(uuid.uuid7()), "epoch": 1}
    theirs = {"enc": b64(os.urandom(64)), "id": str(uuid.uuid7()), "epoch": 1}
    responses = await asyncio.gather(
        data.admin.post(url, json=mine), other.http.post(url, json=theirs)
    )
    assert sorted(r.status_code for r in responses) == [201, 409], [r.text for r in responses]
    winner = next(r for r in responses if r.status_code == 201)
    loser = next(r for r in responses if r.status_code == 409)
    assert problem_type(loser) == "secret-exists"
    listed = (await data.admin.get(f"{data.url}/secrets")).json()
    assert [s["value"] for s in listed] == [winner.json()["value"]]

    again = await other.http.post(url, json=theirs)
    assert (again.status_code, problem_type(again)) == (409, "secret-exists")
    assert (await data.admin.get(f"{data.url}/secrets")).json() == listed
    stale = await data.admin.post(f"{data.url}/secrets/other", json={**mine, "epoch": 2})
    assert (stale.status_code, problem_type(stale)) == (409, "stale-epoch")
    viewer = await data.ring.join(sign_in, role="viewer")
    assert (await viewer.http.post(f"{data.url}/secrets/third", json=mine)).status_code == 403


async def test_an_id_taken_anywhere_gets_one_answer(
    data: Data,
    new_project: NewProject,
    sign_in: SignIn,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    """Unconfirmed item 10 of the review: `existing()` answered 403 for an ID another site
    holds, and 409 for one another project holds."""
    uploader = await data.ring.join(sign_in, role="annotator")
    scoped = await data.admin.patch(
        f"{data.url}/members/{uploader.id}",
        json={"flags": {"canUpload": True}, "siteId": data.sites[1]},
    )
    assert scoped.status_code == 200, scoped.text
    http = uploader.http
    patient = await data.patient(site=0)
    study = await data.post(
        "/studies",
        {"id": str(uuid.uuid7()), "patientId": patient, "ordinal": 0, "encMeta": meta()},
    )
    own_patient = await data.patient(site=1, http=http)

    # Another site's study, named with its own patient or with the caller's.
    for patient_id in (patient, own_patient):
        body = {"id": study["id"], "patientId": patient_id, "ordinal": 0, "encMeta": meta()}
        reused = await http.post(f"{data.url}/studies", json=body)
        assert (reused.status_code, problem_type(reused)) == (409, "id-taken"), patient_id
    # Another site's patient: the same answer as a new ID in that site.
    for patient_id in (patient, str(uuid.uuid7())):
        body = {"id": patient_id, "siteId": data.sites[0], "encMeta": meta()}
        refused = await http.post(f"{data.url}/patients", json=body)
        assert (refused.status_code, problem_type(refused)) == (403, "site-scope"), patient_id
    mine = {"id": patient, "siteId": data.sites[1], "encMeta": meta()}
    taken = await http.post(f"{data.url}/patients", json=mine)
    assert (taken.status_code, problem_type(taken)) == (409, "id-taken")

    # Another project's ID.
    other = Keyring(await new_project())
    await other.rotate()
    site = await other.admin.post(f"{other.url}/sites", json={"name": "Parma"})
    assert site.status_code == 201, site.text
    async with sessionmaker() as db:
        await db.execute(
            update(Project).where(Project.id == other.setup.id).values(status="active")
        )
        await db.commit()
    body = {"id": patient, "siteId": site.json()["id"], "encMeta": meta()}
    elsewhere = await other.admin.post(f"{other.url}/patients", json=body)
    assert (elsewhere.status_code, problem_type(elsewhere)) == (409, "id-taken")
