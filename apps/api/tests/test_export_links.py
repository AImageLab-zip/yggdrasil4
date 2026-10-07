"""Exports, part II (WP-54c): archive parts, completion, links, downloads, expiry, revocation,
purges and the export quota, against the real Garage.

The worker's side uploads through the worker routes as WP-54d's worker will: a URL per chunk,
bound to its length and SHA-256, a PUT with the slot's headers, then the part's and the export's
completion. Every worker request and response is validated against `specs/export/api/`. Links
are followed by a client with no cookies and no `Origin`, as anyone holding one would.
"""

# ruff: noqa: F811 - the fixtures imported from test_exports and test_data are parameters here

import asyncio
import base64
import hashlib
import os
import secrets
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx2
import pytest
from conftest import ClientFactory
from signing import b64
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import Lab, lab  # noqa: F401
from test_data import data, meta  # noqa: F401
from test_exports import Bench, Worker, bench, valid  # noqa: F401
from test_projects import problem_type

from ygg_api import jobs
from ygg_api.exports import sweep as export_sweep
from ygg_api.exports.models import Export, ExportDownload
from ygg_api.instance import purge
from ygg_api.projects.models import Project
from ygg_api.settings import Settings
from ygg_api.storage import Storage
from yggdrasil_processor.crypto import (
    BoundContext,
    Output,
    seal_bound_object,
    seal_key,
    sign_output,
)

MIB = 2**20


def new_token() -> str:
    return "ygx_" + base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("=")


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@pytest.fixture(scope="module")
def export_storage(settings: Settings) -> Storage:
    return Storage.for_exports(settings)


async def keys_of(storage: Storage, export_id: str) -> list[str]:
    return await storage.list_keys(f"x/{export_id}/")


async def link(bench: Bench, export_id: str, token: str | None = None) -> str:
    """Set a fresh link token on the export; returns it."""
    token = token or new_token()
    response = await bench.admin.put(
        f"{bench.url}/exports/{export_id}/link",
        json={
            "token": token,
            "link": {"enc": b64(os.urandom(96)), "id": export_id, "epoch": bench.ring.epoch},
        },
    )
    assert response.status_code == 200, response.text
    return token


async def slot(
    worker: Worker, lease: dict[str, Any], part: int, chunk: int, data: bytes
) -> httpx2.Response:
    body = {
        "lease": lease["lease"],
        "part": part,
        "chunk": chunk,
        "size": len(data),
        "sha256": sha(data),
    }
    valid("part-request", body)
    response = await worker.post(f"/exports/{lease['export']}/parts", body)
    if response.status_code == 200:
        valid("part-response", response.json())
    return response


async def put(http: httpx2.AsyncClient, granted: dict[str, Any], data: bytes) -> int:
    stored = await http.put(granted["url"], content=data, headers=granted["headers"])
    return stored.status_code


async def complete_part(
    worker: Worker, lease: dict[str, Any], part: int, chunks: list[bytes]
) -> httpx2.Response:
    whole = b"".join(chunks)
    body = {
        "lease": lease["lease"],
        "size": len(whole),
        "sha256": sha(whole),
        "chunks": [{"chunk": n, "sha256": sha(c)} for n, c in enumerate(chunks, 1)],
    }
    valid("part-complete-request", body)
    return await worker.post(f"/exports/{lease['export']}/parts/{part}:complete", body)


async def upload_part(
    worker: Worker, lease: dict[str, Any], part: int, chunks: list[bytes]
) -> None:
    async with httpx2.AsyncClient() as http:
        for n, chunk in enumerate(chunks, 1):
            granted = await slot(worker, lease, part, n, chunk)
            assert granted.status_code == 200, granted.text
            assert await put(http, granted.json(), chunk) == 200
    completed = await complete_part(worker, lease, part, chunks)
    assert completed.status_code == 204, completed.text


async def complete(
    worker: Worker, lease: dict[str, Any], parts: list[bytes], **extra: Any
) -> httpx2.Response:
    body = {
        "lease": lease["lease"],
        "parts": [
            {"number": n, "size": len(part), "sha256": sha(part)} for n, part in enumerate(parts, 1)
        ],
        **extra,
    }
    valid("complete-request", body)
    response = await worker.post(f"/exports/{lease['export']}:complete", body)
    if response.status_code == 200:
        valid("export", response.json())
    return response


async def ready(
    bench: Bench, worker: Worker, parts: list[list[bytes]], *, days: int | None = None
) -> tuple[str, str, dict[str, Any]]:
    """A ready `host` export whose parts hold ``parts`` (chunks per part): its ID, link token
    and lease."""
    export_id, _ = await bench.queued(worker)
    if days is not None:
        async with bench.sessionmaker() as db:
            await db.execute(
                update(Export).where(Export.id == uuid.UUID(export_id)).values(days=days)
            )
            await db.commit()
    token = await link(bench, export_id)
    lease = await worker.claim_export()
    assert lease is not None and lease["export"] == export_id
    for number, chunks in enumerate(parts, 1):
        await upload_part(worker, lease, number, chunks)
    done = await complete(worker, lease, [b"".join(chunks) for chunks in parts])
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "ready"
    return export_id, token, lease


def expiry_of(url: str) -> datetime:
    """When a presigned URL stops working: its signing time plus its lifetime."""
    query = parse_qs(urlsplit(url).query)
    signed = datetime.strptime(query["X-Amz-Date"][0], "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)
    return signed + timedelta(seconds=int(query["X-Amz-Expires"][0]))


async def row(bench: Bench, export_id: str) -> Export:
    async with bench.sessionmaker() as db:
        found = await db.get(Export, uuid.UUID(export_id))
        assert found is not None
        return found


async def run_jobs() -> None:
    await jobs.app.run_worker_async(wait=False, install_signal_handlers=False, listen_notify=False)


async def run_sweep(
    sessionmaker: async_sessionmaker[AsyncSession],
    storage: Storage,
    settings: Settings,
    now: datetime | None = None,
) -> dict[str, int]:
    async with sessionmaker() as db:
        return await export_sweep.sweep(db, storage, settings, now)


# --- Parts and completion ---------------------------------------------------------------------


async def test_parts_store_exactly_the_declared_bytes(
    bench: Bench, export_storage: Storage
) -> None:
    worker = await bench.register()
    export_id, _ = await bench.queued(worker)
    lease = await worker.claim_export()
    assert lease is not None
    first, second = os.urandom(5 * MIB), os.urandom(1000)

    async with httpx2.AsyncClient() as http:
        small = os.urandom(1000)
        granted = await slot(worker, lease, 1, 1, small)
        assert granted.status_code == 200, granted.text
        small_slot = granted.json()
        assert set(small_slot["headers"]) == {"x-amz-checksum-sha256"}
        # Storage refuses more bytes, and other bytes of the same length.
        assert await put(http, small_slot, small + b"x") == 403
        assert await put(http, small_slot, os.urandom(len(small))) == 400
        stored = await http.put(small_slot["url"], content=small)  # without the signed digest
        assert stored.status_code in (400, 403)
        assert (await row(bench, export_id)).status.value == "uploading"
        # Asking again for the chunk binds its URL to the new length and digest.
        granted = await slot(worker, lease, 1, 1, first)
        slot_one = granted.json()

        # Completion needs every chunk stored, and every part completed.
        missing = await complete_part(worker, lease, 1, [first])
        assert (missing.status_code, problem_type(missing)) == (409, "upload-incomplete")
        assert await put(http, slot_one, first) == 200
        granted = await slot(worker, lease, 1, 2, second)
        assert await put(http, granted.json(), second) == 200
        unlisted = await complete_part(worker, lease, 1, [first])
        assert (unlisted.status_code, problem_type(unlisted)) == (422, "part-mismatch")
        early = await complete(worker, lease, [first + second])
        assert (early.status_code, problem_type(early)) == (409, "parts-incomplete")
    done = await complete_part(worker, lease, 1, [first, second])
    assert done.status_code == 204, done.text
    again = await complete_part(worker, lease, 1, [first, second])
    assert again.status_code == 204
    reopened = await slot(worker, lease, 1, 3, b"late")
    assert (reopened.status_code, problem_type(reopened)) == (409, "part-complete")

    # A second part, then lost: the next lease keeps part 1 and starts part 2 again.
    async with httpx2.AsyncClient() as http:
        granted = await slot(worker, lease, 2, 1, b"unfinished")
        assert await put(http, granted.json(), b"unfinished") == 200
    await bench.expire(export_id)
    assert await bench.run_expiry() == (1, 0)
    lease = await worker.claim_export()
    assert lease is not None
    assert lease["parts"] == [
        {"number": 1, "size": len(first + second), "sha256": sha(first + second)}
    ]
    stale = await complete_part(worker, lease, 2, [b"unfinished"])
    assert (stale.status_code, problem_type(stale)) == (409, "part-not-open")
    await upload_part(worker, lease, 2, [b"tail"])
    wrong = await complete(worker, lease, [first + second, b"tail"][:1])
    assert (wrong.status_code, problem_type(wrong)) == (409, "parts-incomplete")
    assert len(await export_storage.list_multipart_uploads(f"x/{export_id}/")) == 0

    before = datetime.now(UTC)
    done_export = await complete(worker, lease, [first + second, b"tail"])
    assert done_export.status_code == 200, done_export.text
    stored_row = await row(bench, export_id)
    assert stored_row.status.value == "ready" and stored_row.ready_at is not None
    assert stored_row.ready_at >= before
    assert stored_row.expires_at == stored_row.ready_at + timedelta(days=stored_row.days)
    assert len(await keys_of(export_storage, export_id)) == 2
    detail = await bench.detail(export_id)
    assert [(p["number"], p["size"]) for p in detail["parts"]] == [
        (1, len(first + second)),
        (2, 4),
    ]
    assert detail["size"] == len(first + second) + 4
    events = [e["action"] for e in await bench.events() if e["objectId"] == export_id]
    assert events.count("export.ready") == 1
    repeated = await complete(worker, lease, [first + second, b"tail"])
    assert repeated.status_code == 200


async def test_export_quota(bench: Bench, export_storage: Storage) -> None:
    worker = await bench.register()
    export_id, _ = await bench.queued(worker)
    async with bench.sessionmaker() as db:
        await db.execute(
            update(Project)
            .where(Project.id == bench.ring.setup.id)
            .values(quota_export_bytes=6 * MIB)
        )
        await db.commit()
    lease = await worker.claim_export()
    assert lease is not None
    granted = await slot(worker, lease, 1, 1, os.urandom(5 * MIB))
    assert granted.status_code == 200
    # Asking again for the same chunk replaces its reservation, not adds to it.
    granted = await slot(worker, lease, 1, 1, os.urandom(5 * MIB))
    assert granted.status_code == 200
    over = await slot(worker, lease, 1, 2, os.urandom(2 * MIB))
    assert (over.status_code, problem_type(over)) == (409, "export-quota-exceeded")
    assert (await row(bench, export_id)).status.value == "failed"
    usage = (await bench.detail(export_id))["status"]
    assert usage == "failed"
    # The deferred purge drops the open upload and marks the export purged.
    await run_jobs()
    assert await export_storage.list_multipart_uploads(f"x/{export_id}/") == []
    assert (await row(bench, export_id)).purged_at is not None


# --- Links ------------------------------------------------------------------------------------


async def test_link_downloads_signed_out(
    bench: Bench, make_client: ClientFactory, settings: Settings
) -> None:
    worker = await bench.register()
    content = os.urandom(5 * MIB) + os.urandom(321)
    chunks = [content[: 5 * MIB], content[5 * MIB :]]
    export_id, token, _ = await ready(bench, worker, [chunks])

    async with make_client(origin=None) as anyone, httpx2.AsyncClient() as http:
        assert not anyone.cookies
        followed = await anyone.get(f"/x/{token}")
        assert followed.status_code == 303, followed.text
        url = followed.headers["location"]
        assert not followed.cookies
        assert expiry_of(url) <= (await row(bench, export_id)).expires_at  # type: ignore[operator]

        whole = await http.get(url)
        assert whole.status_code == 200
        assert whole.headers["content-type"] == "application/octet-stream"
        assert whole.headers["content-disposition"] == "attachment"
        assert whole.content == content

        ranged = await http.get(url, headers={"Range": "bytes=100-199"})
        assert ranged.status_code == 206 and ranged.content == content[100:200]

        # A resumed download: the first half, then the rest from where it stopped.
        half = len(content) // 2
        head = await http.get(url, headers={"Range": f"bytes=0-{half - 1}"})
        again = await anyone.get(f"/x/{token}")
        tail = await http.get(again.headers["location"], headers={"Range": f"bytes={half}-"})
        assert tail.status_code == 206
        assert sha(head.content + tail.content) == sha(content)

        # The index, to a client that asks for JSON.
        index = await anyone.get(f"/x/{token}", headers={"Accept": "application/json"})
        assert index.status_code == 200, index.text
        assert index.json()["parts"] == [
            {"number": 1, "size": len(content), "sha256": sha(content), "url": f"/x/{token}/1"}
        ]
        assert (await anyone.get(f"/x/{token}/1")).status_code == 303
        assert (await anyone.get(f"/x/{token}/2")).status_code == 404

    # Every redirect counted; the index is not a download.
    assert (await row(bench, export_id)).downloads == 3
    assert settings.export_download_url_ttl_seconds == 86400


async def test_multi_part_link_lists_its_parts(bench: Bench, make_client: ClientFactory) -> None:
    worker = await bench.register()
    parts = [os.urandom(2000), os.urandom(3000), os.urandom(10)]
    _, token, _ = await ready(bench, worker, [[part] for part in parts])
    async with make_client(origin=None) as anyone, httpx2.AsyncClient() as http:
        index = await anyone.get(f"/x/{token}")
        assert index.status_code == 200, index.text
        listed = index.json()
        assert listed["size"] == sum(len(part) for part in parts)
        assert [(p["number"], p["size"], p["sha256"]) for p in listed["parts"]] == [
            (n, len(part), sha(part)) for n, part in enumerate(parts, 1)
        ]
        for entry, part in zip(listed["parts"], parts, strict=True):
            followed = await anyone.get(entry["url"])
            assert followed.status_code == 303
            assert (await http.get(followed.headers["location"])).content == part


async def test_expiry_stops_the_link_and_the_sweep_deletes_the_files(
    bench: Bench,
    make_client: ClientFactory,
    export_storage: Storage,
    settings: Settings,
) -> None:
    worker = await bench.register()
    export_id, token, _ = await ready(bench, worker, [[os.urandom(500)]], days=1)
    async with make_client(origin=None) as anyone:
        # Close to the expiry, a presigned URL lives only until it.
        soon = datetime.now(UTC) + timedelta(seconds=90)
        async with bench.sessionmaker() as db:
            await db.execute(
                update(Export).where(Export.id == uuid.UUID(export_id)).values(expires_at=soon)
            )
            await db.commit()
        followed = await anyone.get(f"/x/{token}")
        assert followed.status_code == 303
        assert expiry_of(followed.headers["location"]) <= soon

        # Past it, the link answers 410 at once, before any sweep.
        async with bench.sessionmaker() as db:
            await db.execute(
                update(Export)
                .where(Export.id == uuid.UUID(export_id))
                .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
            )
            await db.commit()
        gone = await anyone.get(f"/x/{token}")
        assert (gone.status_code, problem_type(gone)) == (410, "link-expired")
        assert (await anyone.get(f"/x/{token}/1")).status_code == 410

    keys = await keys_of(export_storage, export_id)
    assert len(keys) == 1
    counts = await run_sweep(bench.sessionmaker, export_storage, settings)
    assert counts["expired"] == 1 and counts["purged"] == 1
    assert await export_storage.head(keys[0]) is None
    assert await keys_of(export_storage, export_id) == []
    stored = await row(bench, export_id)
    assert stored.status.value == "expired" and stored.purged_at is not None
    events = [e["action"] for e in await bench.events() if e["objectId"] == export_id]
    assert events[-2:] == ["export.expire", "export.purge"]
    # Sweeping again changes nothing.
    again = await run_sweep(bench.sessionmaker, export_storage, settings)
    assert (again["expired"], again["purged"]) == (0, 0)


async def test_revoke_and_replace(
    bench: Bench, make_client: ClientFactory, export_storage: Storage
) -> None:
    worker = await bench.register()
    export_id, token, _ = await ready(bench, worker, [[os.urandom(700)]])
    async with make_client(origin=None) as anyone:
        assert (await anyone.get(f"/x/{token}")).status_code == 303
        # A replaced link: the old token is unknown, the new one works.
        replaced = await link(bench, export_id)
        old = await anyone.get(f"/x/{token}")
        assert (old.status_code, problem_type(old)) == (404, "not-found")
        assert (await anyone.get(f"/x/{replaced}")).status_code == 303
        # The sealed copy is what admins see; the server never shows the token.
        detail = await bench.detail(export_id)
        assert detail["link"]["id"] == export_id and replaced not in str(detail)

        revoked = await bench.admin.post(f"{bench.url}/exports/{export_id}:revoke")
        assert revoked.status_code == 200, revoked.text
        assert revoked.json()["status"] == "revoked"
        stopped = await anyone.get(f"/x/{replaced}")
        assert (stopped.status_code, problem_type(stopped)) == (410, "link-revoked")
    assert len(await keys_of(export_storage, export_id)) == 1
    await run_jobs()
    assert await keys_of(export_storage, export_id) == []
    assert (await row(bench, export_id)).purged_at is not None
    events = [e["action"] for e in await bench.events() if e["objectId"] == export_id]
    assert events.count("export.link") == 2
    assert events[-2:] == ["export.revoke", "export.purge"]
    twice = await bench.admin.post(f"{bench.url}/exports/{export_id}:revoke")
    assert (twice.status_code, problem_type(twice)) == (409, "export-status")
    relink = await bench.admin.put(
        f"{bench.url}/exports/{export_id}/link",
        json={"token": new_token(), "link": {"enc": b64(b"x"), "id": export_id, "epoch": 1}},
    )
    assert (relink.status_code, problem_type(relink)) == (409, "export-final")


async def test_link_shapes_and_states(bench: Bench, make_client: ClientFactory) -> None:
    worker = await bench.register()
    export_id, _ = await bench.queued(worker)
    url = f"{bench.url}/exports/{export_id}/link"
    sealed = {"enc": b64(b"x" * 40), "id": export_id, "epoch": bench.ring.epoch}
    for token in ("ygx_short", "abc_" + "A" * 43, new_token() + "="):
        refused = await bench.admin.put(url, json={"token": token, "link": sealed})
        assert refused.status_code == 422, token
    other = await bench.admin.put(
        url, json={"token": new_token(), "link": {**sealed, "id": str(uuid.uuid7())}}
    )
    assert (other.status_code, problem_type(other)) == (422, "invalid-link")
    stale = await bench.admin.put(
        url, json={"token": new_token(), "link": {**sealed, "epoch": bench.ring.epoch + 1}}
    )
    assert (stale.status_code, problem_type(stale)) == (409, "stale-epoch")
    token = await link(bench, export_id)
    async with make_client(origin=None) as anyone:
        early = await anyone.get(f"/x/{token}")
        assert (early.status_code, problem_type(early)) == (409, "export-not-ready")
    cancelled = await bench.admin.post(f"{bench.url}/exports/{export_id}:cancel")
    assert cancelled.status_code == 200
    async with make_client(origin=None) as anyone:
        ended = await anyone.get(f"/x/{token}")
        assert (ended.status_code, problem_type(ended)) == (410, "link-gone")
    not_ready = await bench.admin.post(f"{bench.url}/exports/{export_id}:revoke")
    assert (not_ready.status_code, problem_type(not_ready)) == (409, "export-status")


async def test_unknown_tokens_are_rate_limited(make_client: ClientFactory) -> None:
    # A fixed one-minute window: start well inside one.
    if time.time() % 60 > 50:
        await asyncio.sleep(61 - time.time() % 60)
    async with make_client(ip="203.0.113.9", origin=None) as anyone:
        for _ in range(9):
            missed = await anyone.get(f"/x/{new_token()}")
            assert (missed.status_code, problem_type(missed)) == (404, "not-found")
        limited = await anyone.get("/x/not-even-a-token")
        assert (limited.status_code, problem_type(limited)) == (429, "rate-limited")
        assert "retry-after" in limited.headers
    async with make_client(ip="198.51.100.4", origin=None) as elsewhere:
        assert (await elsewhere.get(f"/x/{new_token()}")).status_code == 404


async def test_downloads_are_counted_and_audited_per_network_and_hour(
    bench: Bench, make_client: ClientFactory
) -> None:
    worker = await bench.register()
    export_id, token, _ = await ready(bench, worker, [[os.urandom(100)]])
    async with make_client(ip="192.0.2.10", origin=None) as one:
        for _ in range(10):
            assert (await one.get(f"/x/{token}")).status_code == 303
    async with make_client(ip="192.0.2.77", origin=None) as same_network:
        assert (await same_network.get(f"/x/{token}")).status_code == 303
    async with make_client(ip="198.51.100.20", origin=None) as other:
        assert (await other.get(f"/x/{token}")).status_code == 303
    assert (await row(bench, export_id)).downloads == 12
    async with bench.sessionmaker() as db:
        networks = list(
            await db.execute(
                select(ExportDownload.network, func.count())
                .where(ExportDownload.export_id == uuid.UUID(export_id))
                .group_by(ExportDownload.network)
                .order_by(ExportDownload.network)
            )
        )
    assert [tuple(item) for item in networks] == [("192.0.2.0/24", 11), ("198.51.100.0/24", 1)]
    events = [e["action"] for e in await bench.events() if e["objectId"] == export_id]
    assert events.count("export.download") == 2
    assert (await bench.detail(export_id))["downloads"] == 12


# --- Worker destination, cancellation, reconciliation -----------------------------------------


async def test_worker_destination_and_purge_confirmation(bench: Bench) -> None:
    worker = await bench.register()
    root = await bench.root()
    export_id = await bench.new_draft(worker, destination="worker")
    items, _ = await bench.selection(worker, root)
    assert (await bench.add(export_id, items)).status_code == 200
    assert (await bench.start(export_id)).status_code == 200
    no_link = await bench.admin.put(
        f"{bench.url}/exports/{export_id}/link",
        json={
            "token": new_token(),
            "link": {"enc": b64(b"x"), "id": export_id, "epoch": bench.ring.epoch},
        },
    )
    assert (no_link.status_code, problem_type(no_link)) == (409, "export-destination")
    lease = await worker.claim_export()
    assert lease is not None
    refused = await slot(worker, lease, 1, 1, b"x")
    assert (refused.status_code, problem_type(refused)) == (409, "export-destination")

    archive = os.urandom(64)
    missing = await complete(worker, lease, [archive])
    assert (missing.status_code, problem_type(missing)) == (422, "location-required")
    location_id, location_key = str(uuid.uuid7()), os.urandom(32)
    epoch_key = bench.ring.epochs[bench.ring.epoch]
    sealed_key = seal_key(
        bytes(epoch_key.public_key),
        location_key,
        purpose="object-key",
        subject_id=location_id,
        epoch=bench.ring.epoch,
    )
    ciphertext = seal_bound_object(
        location_key,
        b'{"level":"info","message":"/mnt/exports/archive.zip"}',
        BoundContext.job_log(str(bench.ring.setup.id), export_id),
        object_id=location_id,
    )
    signature = sign_output(
        bytes(worker.keys.signing),
        root,
        Output(worker.id, "job-log", location_id, bench.ring.epoch, sealed_key, ciphertext),
    )
    location = {
        "id": location_id,
        "content": {
            "epoch": bench.ring.epoch,
            "sealedKey": b64(sealed_key),
            "ciphertext": b64(ciphertext),
            "signature": b64(signature),
        },
    }
    done = await complete(worker, lease, [archive], location=location)
    assert done.status_code == 200, done.text
    detail = await bench.detail(export_id)
    assert detail["location"] == location
    assert detail["parts"] == [{"number": 1, "size": 64, "sha256": sha(archive)}]

    purges = await worker.get("/exports/purges")
    assert purges.status_code == 200 and purges.json() == {"exports": []}
    early = await worker.post(f"/exports/{export_id}:purged")
    assert (early.status_code, problem_type(early)) == (409, "export-status")
    assert (await bench.admin.post(f"{bench.url}/exports/{export_id}:revoke")).status_code == 200
    purges = await worker.get("/exports/purges")
    valid("purges", purges.json())
    assert purges.json() == {"exports": [{"export": export_id, "reason": "revoked"}]}
    confirmed = await worker.post(f"/exports/{export_id}:purged")
    assert confirmed.status_code == 204, confirmed.text
    assert (await worker.get("/exports/purges")).json() == {"exports": []}
    assert (await row(bench, export_id)).purged_at is not None
    assert (await worker.post(f"/exports/{export_id}:purged")).status_code == 204
    events = [e["action"] for e in await bench.events() if e["objectId"] == export_id]
    assert events[-3:] == ["export.ready", "export.revoke", "export.purge"]


async def test_cancel_and_failure_delete_stored_parts(
    bench: Bench, export_storage: Storage
) -> None:
    worker = await bench.register()
    export_id, _ = await bench.queued(worker)
    lease = await worker.claim_export()
    assert lease is not None
    await upload_part(worker, lease, 1, [os.urandom(300)])
    async with httpx2.AsyncClient() as http:
        granted = await slot(worker, lease, 2, 1, b"open")
        assert await put(http, granted.json(), b"open") == 200
    assert len(await keys_of(export_storage, export_id)) == 1
    assert (await bench.admin.post(f"{bench.url}/exports/{export_id}:cancel")).status_code == 200
    beat = await worker.beat_export(lease)
    assert beat.json()["status"] == "cancelled"
    await run_jobs()
    assert await keys_of(export_storage, export_id) == []
    assert await export_storage.list_multipart_uploads(f"x/{export_id}/") == []
    assert (await row(bench, export_id)).purged_at is not None

    second, _ = await bench.queued(worker)
    lease = await worker.claim_export()
    assert lease is not None and lease["export"] == second
    await upload_part(worker, lease, 1, [os.urandom(300)])
    failed = await worker.fail_export(lease, {"lease": lease["lease"]})
    assert failed.status_code == 200
    await run_jobs()
    assert await keys_of(export_storage, second) == []


async def test_reconciliation_and_the_asset_sweeps(
    bench: Bench,
    export_storage: Storage,
    storage: Storage,
    settings: Settings,
) -> None:
    worker = await bench.register()
    export_id, token, _ = await ready(bench, worker, [[os.urandom(200)]])
    # Objects with no live export: one under an unknown export, one under no export at all.
    orphan = f"x/{uuid.uuid7()}/{secrets.token_hex(16)}/part-0001.zip"
    stray = "planted/notes.txt"
    for key in (orphan, stray):
        await asyncio.to_thread(
            export_storage.client.put_object, Bucket=export_storage.bucket, Key=key, Body=b"x"
        )
    upload = await export_storage.create_multipart_upload(f"x/{uuid.uuid7()}/a/part-0001.zip")

    # The asset sweeps, run as if days had passed, leave the export bucket alone.
    later = datetime.now(UTC) + timedelta(days=40)
    async with bench.sessionmaker() as db:
        await purge.abort_stale_uploads(db, storage, now=later)
        await purge.reconcile_prefixes(db, storage, now=later, grace=timedelta(0))
        await purge.purge_assets(db, storage, timedelta(0), now=later)
    kept = await export_storage.list_keys()
    assert {orphan, stray} <= set(kept)
    assert any(u["UploadId"] == upload for u in await export_storage.list_multipart_uploads(""))

    counts = await run_sweep(bench.sessionmaker, export_storage, settings)
    assert counts["reconciled"] >= 3
    left = await export_storage.list_keys()
    assert orphan not in left and stray not in left
    assert all(u["UploadId"] != upload for u in await export_storage.list_multipart_uploads(""))
    # The live export keeps its archive.
    assert len(await keys_of(export_storage, export_id)) == 1
    async with bench.make_client(origin=None) as anyone:
        assert (await anyone.get(f"/x/{token}")).status_code == 303


async def test_unfinished_exports_fail_after_the_build_timeout(
    bench: Bench, export_storage: Storage, settings: Settings
) -> None:
    worker = await bench.register()
    export_id, _ = await bench.queued(worker)
    later = datetime.now(UTC) + timedelta(hours=settings.export_build_timeout_hours, minutes=1)
    counts = await run_sweep(bench.sessionmaker, export_storage, settings, now=later)
    assert counts["failed"] == 1
    stored = await row(bench, export_id)
    assert stored.status.value == "failed" and stored.purged_at is not None
