# ruff: noqa: F811  (pytest fixtures imported from test_data share their parameters' names)
"""Upload integrity (WP-39, review findings M6, L5, L6 and L21), against the compose Garage.

A presigned upload URL stores exactly the bytes its asset row declares, once; only the member who
reserved a pending asset can get URLs for it; aborted and abandoned uploads do not hold quota for
good; and a deletion that waited on the project lock is stamped after the URLs issued meanwhile.
"""

import asyncio
import base64
import hashlib
import os
import uuid
from collections.abc import Awaitable
from datetime import UTC, datetime, timedelta

import httpx2
from conftest import SignIn
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_data import (  # noqa: F401
    MIB,
    Data,
    _bucket_configured,
    asset_body,
    container_length,
    data,
    small_parts,
    upload,
)
from test_projects import problem_type

from ygg_api.data.models import Asset, Series
from ygg_api.instance import purge
from ygg_api.projects.models import Project
from ygg_api.settings import Settings
from ygg_api.storage import Storage

LATER = timedelta(days=2)
"""Far enough ahead for every sweep's age limit."""


def key_of(data: Data, asset_id: str) -> str:
    return f"p/{data.ring.setup.id}/a/{asset_id}"


async def refused(sending: Awaitable[httpx2.Response]) -> bool:
    """Whether storage refused a PUT: an error status, or a connection it closed while the
    oversized body was still arriving."""
    try:
        response = await sending
    except httpx2.TransportError:
        return True
    return response.status_code in {400, 403}


async def stored(storage: Storage, key: str) -> bytes:
    got = await asyncio.to_thread(storage.client.get_object, Bucket=storage.bucket, Key=key)
    return got["Body"].read()


async def set_quota(sessionmaker: async_sessionmaker[AsyncSession], data: Data, quota: int) -> None:
    async with sessionmaker() as db:
        await db.execute(
            update(Project)
            .where(Project.id == data.ring.setup.id)
            .values(quota_storage_bytes=quota)
        )
        await db.commit()


# --- Bound URLs (M6) --------------------------------------------------------------------------


async def test_the_put_url_cannot_replace_a_completed_object(data: Data, storage: Storage) -> None:
    series = await data.series()
    content = os.urandom(container_length(150))
    body = asset_body(series, content)
    [slot] = (await data.post("/assets", {"assets": [body]}))["slots"]
    await upload(slot, content)
    done = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert done.status_code == 200, done.text

    other = os.urandom(len(content))
    url, headers = slot["upload"]["url"], slot["upload"]["headers"]
    own_checksum = {
        **headers,
        "x-amz-checksum-sha256": base64.b64encode(hashlib.sha256(other).digest()).decode(),
    }
    async with httpx2.AsyncClient() as http:
        for sent in (other, os.urandom(5 * MIB)):
            for with_headers in (headers, own_checksum):
                assert await refused(http.put(url, content=sent, headers=with_headers))
    kept = await stored(storage, key_of(data, body["id"]))
    assert kept == content
    assert base64.b64encode(hashlib.sha256(kept).digest()).decode() == done.json()["sha256"]


async def test_a_put_with_more_bytes_than_declared_is_refused(data: Data, storage: Storage) -> None:
    series = await data.series()
    declared = os.urandom(container_length(1))
    body = asset_body(series, declared)
    [slot] = (await data.post("/assets", {"assets": [body]}))["slots"]
    async with httpx2.AsyncClient() as http:
        bigger = declared + os.urandom(MIB)
        assert await refused(
            http.put(slot["upload"]["url"], content=bigger, headers=slot["upload"]["headers"])
        )
    assert await storage.head(key_of(data, body["id"])) is None


async def test_a_part_with_more_bytes_than_declared_is_refused(
    data: Data,
    storage: Storage,
    small_parts: Settings,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    series = await data.series()
    content = os.urandom(container_length(7 * MIB))
    body = asset_body(series, content)
    [slot] = (await data.post("/assets", {"assets": [body]}))["slots"]
    assert slot["upload"]["method"] == "multipart"
    first, last = slot["upload"]["parts"]
    async with httpx2.AsyncClient() as http:
        # A 5 MiB part URL carrying 6 MiB, and the short last part carrying a full part.
        assert await refused(http.put(first["url"], content=content[: 6 * MIB]))
        assert await refused(http.put(last["url"], content=os.urandom(5 * MIB)))
    async with sessionmaker() as db:
        upload_id = await db.scalar(
            select(Asset.upload_id).where(Asset.id == uuid.UUID(body["id"]))
        )
    assert upload_id is not None
    assert await storage.list_parts(key_of(data, body["id"]), upload_id) == []


async def test_an_annotators_derived_slot_is_bound_too(
    data: Data, sign_in: SignIn, storage: Storage
) -> None:
    annotator = await data.ring.join(sign_in, role="annotator")
    series = await data.series()
    declared = os.urandom(container_length(1))
    body = asset_body(series, declared, role="derived")
    reserved = await annotator.http.post(f"{data.url}/assets", json={"assets": [body]})
    assert reserved.status_code == 201, reserved.text
    [slot] = reserved.json()["slots"]
    async with httpx2.AsyncClient() as http:
        assert await refused(
            http.put(
                slot["upload"]["url"], content=os.urandom(MIB), headers=slot["upload"]["headers"]
            )
        )
    assert await storage.head(key_of(data, body["id"])) is None


# --- Completion verifies the checksum (M6) ----------------------------------------------------


async def test_completion_refuses_an_object_whose_checksum_differs(
    data: Data, storage: Storage
) -> None:
    series = await data.series()
    content = os.urandom(container_length(5000))
    body = asset_body(series, content)
    [slot] = (await data.post("/assets", {"assets": [body]}))["slots"]
    key = key_of(data, body["id"])
    # Bytes of the right length but not the declared ones, as a storage that ignored the signed
    # checksum (or a write past the presigned URL) would hold.
    await asyncio.to_thread(
        storage.client.put_object, Bucket=storage.bucket, Key=key, Body=os.urandom(len(content))
    )
    refused_ = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert (refused_.status_code, problem_type(refused_)) == (409, "checksum-mismatch")
    assert await storage.head(key) is None
    assert (await data.admin.get(f"{data.url}/assets/{body['id']}")).json()["state"] == "pending"

    retry = (await data.post("/assets", {"assets": [body]}))["slots"][0]
    await upload(retry, content)
    done = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert done.status_code == 200, done.text
    del slot


async def test_completion_refuses_multipart_bytes_whose_checksum_differs(
    data: Data, storage: Storage, small_parts: Settings
) -> None:
    """Parts are bound by length only (the contracts give no part checksums), so completion
    hashes the assembled object."""
    series = await data.series()
    content = os.urandom(container_length(7 * MIB))
    body = asset_body(series, content)
    [slot] = (await data.post("/assets", {"assets": [body]}))["slots"]
    tampered = bytearray(content)
    tampered[6 * MIB] ^= 1
    await upload(slot, bytes(tampered))
    refused_ = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert (refused_.status_code, problem_type(refused_)) == (409, "checksum-mismatch")
    assert await storage.head(key_of(data, body["id"])) is None

    retry = (await data.post("/assets", {"assets": [body]}))["slots"][0]
    await upload(retry, content)
    done = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert done.status_code == 200, done.text
    assert await stored(storage, key_of(data, body["id"])) == content


# --- Pending ownership (L5) -------------------------------------------------------------------


async def test_only_the_creator_gets_urls_for_a_pending_asset(data: Data, storage: Storage) -> None:
    series = await data.series()
    content = os.urandom(container_length(300))
    body = asset_body(series, content)
    await data.post("/assets", {"assets": [body]})

    # Everything the slot request needs is visible to other members through GET …/assets.
    listed = (await data.second_admin.http.get(f"{data.url}/assets")).json()["items"]
    [row] = [item for item in listed if item["id"] == body["id"]]
    taken = await data.second_admin.http.post(
        f"{data.url}/assets",
        json={"assets": [{**body, "size": row["size"], "sha256": row["sha256"]}]},
    )
    assert (taken.status_code, problem_type(taken)) == (409, "id-taken")
    finishing = await data.second_admin.http.post(f"{data.url}/assets/{body['id']}/complete")
    assert finishing.status_code == 403, finishing.text

    [mine] = (await data.post("/assets", {"assets": [body]}))["slots"]
    await upload(mine, content)
    done = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert done.status_code == 200, done.text


# --- Aborted and abandoned uploads (L6) -------------------------------------------------------


async def test_a_slot_after_the_stale_upload_sweep_starts_a_new_upload(
    data: Data,
    storage: Storage,
    small_parts: Settings,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    series = await data.series()
    content = os.urandom(container_length(7 * MIB))
    body = asset_body(series, content)
    [slot] = (await data.post("/assets", {"assets": [body]}))["slots"]
    async with httpx2.AsyncClient() as http:
        part = slot["upload"]["parts"][0]
        assert (await http.put(part["url"], content=content[: 5 * MIB])).status_code == 200

    async with sessionmaker() as db:
        later = datetime.now(UTC) + LATER
        prefix = f"p/{data.ring.setup.id}/"  # Only this project's: the dev bucket is shared.
        assert await purge.abort_stale_uploads(db, storage, later, prefix) == 1
    async with sessionmaker() as db:
        row = await db.get(Asset, uuid.UUID(body["id"]))
        assert row is not None and row.upload_id is None

    retry = (await data.post("/assets", {"assets": [body]}))["slots"][0]
    await upload(retry, content)
    done = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert done.status_code == 200, done.text


async def test_a_slot_on_an_upload_storage_dropped_starts_a_new_upload(
    data: Data,
    storage: Storage,
    small_parts: Settings,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    """The bucket's lifecycle rule aborts uploads without telling the API."""
    series = await data.series()
    content = os.urandom(container_length(7 * MIB))
    body = asset_body(series, content)
    await data.post("/assets", {"assets": [body]})
    async with sessionmaker() as db:
        upload_id = await db.scalar(
            select(Asset.upload_id).where(Asset.id == uuid.UUID(body["id"]))
        )
    assert upload_id is not None
    await storage.abort_multipart_upload(key_of(data, body["id"]), upload_id)

    retry = (await data.post("/assets", {"assets": [body]}))["slots"][0]
    await upload(retry, content)
    done = await data.admin.post(f"{data.url}/assets/{body['id']}/complete")
    assert done.status_code == 200, done.text


async def test_the_abandoned_upload_sweep_frees_the_quota(
    data: Data,
    storage: Storage,
    settings: Settings,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    series = await data.series()
    content = os.urandom(container_length(3000))
    body = asset_body(series, content)
    [slot] = (await data.post("/assets", {"assets": [body]}))["slots"]
    await upload(slot, content)  # Stored, never completed.
    await set_quota(sessionmaker, data, len(content))
    full = await data.admin.post(
        f"{data.url}/assets", json={"assets": [asset_body(series, content)]}
    )
    assert (full.status_code, problem_type(full)) == (409, "quota-exceeded")

    async with sessionmaker() as db:
        # A pending asset whose URLs may still be in use stays.
        assert await purge.tombstone_abandoned(db, settings) == 0
        assert await purge.tombstone_abandoned(db, settings, datetime.now(UTC) + LATER) == 1
        await db.commit()
    assert (await data.admin.get(f"{data.url}/assets/{body['id']}")).status_code == 404
    again = await data.admin.post(
        f"{data.url}/assets", json={"assets": [asset_body(series, content)]}
    )
    assert again.status_code == 201, again.text

    async with sessionmaker() as db:
        assert await purge.purge_assets(db, storage, timedelta(0), datetime.now(UTC) + LATER) >= 1
    assert await storage.head(key_of(data, body["id"])) is None
    events = (await data.admin.get(f"{data.url}/audit")).json()
    assert {"action": "asset.delete", "objectId": body["id"]}.items() <= next(
        event for event in events if event.get("objectId") == body["id"]
    ).items()


# --- Deletion times (L21) ---------------------------------------------------------------------


async def test_a_deletion_that_waited_on_the_lock_is_stamped_after_it(
    data: Data, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    """A slot request holds the project lock while it issues URLs; a deletion queued behind it
    must not carry a time from before they were issued, or the purge could delete the object
    while one of those URLs still accepts a PUT."""
    series = await data.series()
    body = asset_body(series, os.urandom(container_length(10)))
    await data.post("/assets", {"assets": [body]})

    async with sessionmaker() as holder:
        await holder.scalar(
            select(Project.id).where(Project.id == data.ring.setup.id).with_for_update()
        )
        deleting = asyncio.create_task(data.admin.delete(f"{data.url}/series/{series}"))
        async with sessionmaker() as watcher:
            for _ in range(100):
                waiting = await watcher.scalar(
                    text("SELECT count(*) FROM pg_locks WHERE NOT granted")
                )
                await watcher.rollback()
                if waiting:
                    break
                await asyncio.sleep(0.05)
            assert waiting, "the deletion never waited on the lock"
        await asyncio.sleep(0.2)
        issued = await holder.scalar(text("SELECT clock_timestamp()"))
        await holder.commit()
    response = await deleting
    assert response.status_code == 204, response.text

    async with sessionmaker() as db:
        asset = await db.get(Asset, uuid.UUID(body["id"]))
        row = await db.get(Series, uuid.UUID(series))
        assert asset is not None and row is not None
        assert asset.deleted_at is not None and asset.deleted_at > issued
        assert row.deleted_at is not None and row.deleted_at > issued
