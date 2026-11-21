"""Pairing codes for processors and export workers another institution runs (architecture §12,
`specs/processor/api-v1.md` §4.2).

The admin makes a code; the processor side (an HTTP client without cookies or `Origin`, and the
SDK's `yggdrasil_processor.pairing`) enters it with its descriptor and keys; the admin registers
what arrived the usual way and hands over the root; the processor collects its token and the
root with a signed claim. Requests and responses of the processor side are validated against
`specs/processor/api/`.
"""

# ruff: noqa: F811 - fixtures imported from other test modules are parameters here

import asyncio
import base64
import hashlib
import json
import os
import sys
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx2
import pytest
from conftest import WEB_ORIGIN
from fastapi import FastAPI
from signing import Identity, b64
from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import lab  # noqa: F401
from test_data import data  # noqa: F401
from test_export_links import served
from test_export_worker import Rig, rig  # noqa: F401
from test_processors import THRESHOLD, Bench, bench, signed_claim, valid  # noqa: F401
from test_projects import problem_type

from ygg_api.auth import ratelimit
from ygg_api.auth.models import RateLimitCounter
from ygg_api.processors import pairings
from ygg_api.processors.models import ProcessorPairing
from ygg_api.settings import get_settings
from yggdrasil_processor.export import DESCRIPTOR as WORKER_DESCRIPTOR
from yggdrasil_processor.keys import ProcessorKeys
from yggdrasil_processor.pairing import pair

DESCRIPTOR_BYTES = json.dumps(THRESHOLD, indent=2).encode()
REDEEM = "/v1/processors/pairings/redeem"


@pytest.fixture(autouse=True)
async def fresh_limits(sessionmaker: async_sessionmaker[AsyncSession]) -> AsyncIterator[None]:
    """Wrong codes count per client network and instance-wide: each test starts from zero."""

    async def clear() -> None:
        settings = get_settings()
        buckets = [
            ratelimit.subject_hash(settings, "pairing-failure-ip", "testclient"),
            ratelimit.subject_hash(settings, "pairing-failure-ip", "127.0.0.1"),
            ratelimit.subject_hash(settings, "pairing-failure", "all"),
        ]
        async with sessionmaker() as db:
            await db.execute(delete(RateLimitCounter).where(RateLimitCounter.bucket.in_(buckets)))
            await db.commit()

    await clear()
    yield
    await clear()


async def processor_client(bench: Bench) -> httpx2.AsyncClient:
    return await bench.stack.enter_async_context(bench.make_client(origin=None))


async def new_code(bench: Bench, kind: str = "processor") -> tuple[str, dict[str, Any]]:
    response = await bench.admin.post(f"{bench.url}/pairings", json={"kind": kind})
    assert response.status_code == 201, response.text
    body = response.json()
    return str(body["code"]), body["pairing"]


def redeem_body(
    code: str, keys: Identity, descriptor: bytes = DESCRIPTOR_BYTES, kind: str = "processor"
) -> dict[str, Any]:
    body = {
        "code": code,
        "kind": kind,
        "descriptorBytes": b64(descriptor),
        "publicKeys": {"x25519": b64(keys.x25519), "ed25519": b64(keys.ed25519)},
    }
    valid("pairing-redeem-request", body)
    return body


async def register_paired(
    bench: Bench, x25519: bytes, ed25519: bytes, descriptor: bytes = DESCRIPTOR_BYTES
) -> str:
    """What the admin's browser does with a pairing: sign and register its descriptor and keys."""
    processor_id = uuid.uuid7()
    body = {
        "processor": "threshold",
        "descriptor": json.loads(descriptor),
        "descriptorBytes": b64(descriptor),
        "publicKeys": {"x25519": b64(x25519), "ed25519": b64(ed25519)},
        "access": "per-job",
        "signed": bench.ring.sign(
            "processor",
            processorId=str(processor_id),
            entryId="threshold",
            descriptorSha256=hashlib.sha256(descriptor).digest(),
            x25519=x25519,
            ed25519=ed25519,
            access="per-job",
        ),
    }
    response = await bench.admin.post(f"{bench.url}/processors", json=body)
    assert response.status_code == 201, response.text
    return str(processor_id)


def root_of(bench: Bench) -> bytes:
    root = bench.ring.setup.log.root
    assert root is not None
    return root


async def test_a_processor_pairs(bench: Bench) -> None:
    code, made = await new_code(bench)
    assert len(code) == 9 and code[4] == "-"
    assert set(code.replace("-", "")) <= set(pairings.ALPHABET)
    assert made["status"] == "waiting" and made["publicKeys"] is None
    async with bench.sessionmaker() as db:
        row = await db.get_one(ProcessorPairing, uuid.UUID(made["id"]))
        # Only a keyed hash of the code is stored.
        assert code.replace("-", "").encode() not in row.code_hash
        assert row.code_hash == pairings.code_hash(get_settings(), code.replace("-", ""))

    http = await processor_client(bench)
    keys = Identity()
    # Case, spaces and the dash do not matter.
    typed = f" {code.lower().replace('-', ' ')} "
    response = await http.post(REDEEM, json=redeem_body(typed, keys))
    assert response.status_code == 200, response.text
    redeemed = response.json()
    valid("pairing-redeem-response", redeemed)
    assert redeemed["pairing"] == made["id"]
    # It works once.
    again = await http.post(REDEEM, json=redeem_body(code, keys))
    assert (again.status_code, problem_type(again)) == (404, "invalid-code")

    shown = (await bench.admin.get(f"{bench.url}/pairings/{made['id']}")).json()
    assert shown["status"] == "entered"
    assert base64.b64decode(shown["descriptorBytes"]) == DESCRIPTOR_BYTES
    assert shown["publicKeys"] == {"x25519": b64(keys.x25519), "ed25519": b64(keys.ed25519)}
    listed = (await bench.admin.get(f"{bench.url}/pairings")).json()
    assert [p["id"] for p in listed] == [made["id"]]

    collect = f"/v1/processors/pairings/{made['id']}/collect"
    waiting = await http.post(collect, json=signed_claim(keys))
    assert waiting.status_code == 200, waiting.text
    valid("pairing-collect-response", waiting.json())
    assert waiting.json()["status"] == "entered" and waiting.json()["token"] is None

    processor_id = await register_paired(bench, keys.x25519, keys.ed25519)
    completion = {"processor": processor_id, "root": b64(root_of(bench))}
    done = await bench.admin.post(f"{bench.url}/pairings/{made['id']}/complete", json=completion)
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "registered"

    request = signed_claim(keys)
    valid("pairing-collect-request", request)
    collected = await http.post(collect, json=request)
    assert collected.status_code == 200, collected.text
    body = collected.json()
    valid("pairing-collect-response", body)
    assert body["status"] == "connected"
    assert body["processor"] == processor_id
    assert base64.b64decode(body["root"]) == root_of(bench)
    context = await http.get(
        f"/v1/processors/{processor_id}/context",
        headers={"Authorization": f"Bearer {body['token']}"},
    )
    assert context.status_code == 200, context.text
    assert (await bench.admin.get(f"{bench.url}/pairings/{made['id']}")).json()[
        "status"
    ] == "connected"
    actions = await bench.actions()
    for action in (
        "processor.pairing-create",
        "processor.pairing-redeem",
        "processor.pairing-complete",
        "processor.claim",
    ):
        assert action in actions


async def test_the_sdk_pairs(bench: Bench) -> None:
    """`yggdrasil_processor.pairing.pair` against the server: enter, wait, collect."""
    http = await processor_client(bench)
    keys = ProcessorKeys.generate()
    code, made = await new_code(bench)

    async def admin_registers(_: float) -> None:
        shown = (await bench.admin.get(f"{bench.url}/pairings/{made['id']}")).json()
        if shown["status"] != "entered":
            return
        processor_id = await register_paired(bench, keys.x25519, keys.ed25519)
        completion = {"processor": processor_id, "root": b64(root_of(bench))}
        response = await bench.admin.post(
            f"{bench.url}/pairings/{made['id']}/complete", json=completion
        )
        assert response.status_code == 200, response.text

    paired = await pair(
        http, WEB_ORIGIN, code, "processor", keys, DESCRIPTOR_BYTES, sleep=admin_registers
    )
    assert paired.root == root_of(bench)
    assert paired.project == bench.url.rsplit("/", 1)[1]
    context = await http.get(
        f"/v1/processors/{paired.processor}/context",
        headers={"Authorization": f"Bearer {paired.token}"},
    )
    assert context.status_code == 200, context.text


async def test_codes_are_checked(bench: Bench) -> None:
    http = await processor_client(bench)
    keys = Identity()
    code, made = await new_code(bench)

    # The wrong program, or a descriptor that does not validate: refused, the code still works.
    worker = await http.post(REDEEM, json=redeem_body(code, keys, kind="export-worker"))
    assert (worker.status_code, problem_type(worker)) == (409, "wrong-kind")
    bad = await http.post(REDEEM, json=redeem_body(code, keys, descriptor=b'{"id": 1}'))
    assert (bad.status_code, problem_type(bad)) == (422, "descriptor-invalid")
    assert (await http.post(REDEEM, json=redeem_body(code, keys))).status_code == 200

    # Another processor's claim collects nothing.
    collect = f"/v1/processors/pairings/{made['id']}/collect"
    other = await http.post(collect, json=signed_claim(Identity()))
    assert (other.status_code, problem_type(other)) == (401, "invalid-claim")

    # The registration must be the one the processor asked for, and the root the project's.
    url = f"{bench.url}/pairings/{made['id']}/complete"
    stranger = Identity()
    wrong = await register_paired(bench, stranger.x25519, stranger.ed25519)
    mismatch = await bench.admin.post(url, json={"processor": wrong, "root": b64(root_of(bench))})
    assert (mismatch.status_code, problem_type(mismatch)) == (409, "pairing-mismatch")
    processor_id = await register_paired(bench, keys.x25519, keys.ed25519)
    forged = await bench.admin.post(url, json={"processor": processor_id, "root": b64(bytes(32))})
    assert (forged.status_code, problem_type(forged)) == (409, "root-mismatch")

    # Cancelled: the pairing is gone, its processor collects nothing.
    cancelled = await bench.admin.delete(f"{bench.url}/pairings/{made['id']}")
    assert cancelled.status_code == 204
    gone = await http.post(collect, json=signed_claim(keys))
    assert gone.status_code == 404

    # An expired code no longer works, and the expiry task deletes it.
    late, late_made = await new_code(bench)
    async with bench.sessionmaker() as db:
        await db.execute(
            update(ProcessorPairing)
            .where(ProcessorPairing.id == uuid.UUID(late_made["id"]))
            .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
        )
        await db.commit()
    expired = await http.post(REDEEM, json=redeem_body(late, keys))
    assert (expired.status_code, problem_type(expired)) == (404, "invalid-code")
    async with bench.sessionmaker() as db:
        assert await pairings.purge_expired(db) >= 1
        await db.commit()
        assert await db.get(ProcessorPairing, uuid.UUID(late_made["id"])) is None


async def test_wrong_codes_are_limited(bench: Bench) -> None:
    http = await processor_client(bench)
    keys = Identity()
    code, _ = await new_code(bench)
    for attempt in range(pairings.FAILURES_PER_NETWORK):
        response = await http.post(REDEEM, json=redeem_body(f"WRNG-{attempt:04d}", keys))
        assert (response.status_code, problem_type(response)) == (404, "invalid-code")
    # Past the limit even the right code is refused: guessing learns nothing more.
    limited = await http.post(REDEEM, json=redeem_body(code, keys))
    assert (limited.status_code, problem_type(limited)) == (429, "rate-limited")
    assert "Retry-After" in limited.headers


async def test_open_pairings_are_capped(bench: Bench) -> None:
    for _ in range(pairings.MAX_LIVE):
        await new_code(bench)
    response = await bench.admin.post(f"{bench.url}/pairings", json={"kind": "processor"})
    assert (response.status_code, problem_type(response)) == (409, "too-many-pairings")


async def test_an_export_worker_pairs_from_its_command_line(
    rig: Rig, app: FastAPI, tmp_path: Path
) -> None:
    """`ygg-export-worker pair CODE` as its own process: it makes its keys, waits for the admin,
    checks the log against the root it receives, keeps the token, and `check` then passes with
    the settings it printed."""
    response = await rig.admin.post(f"{rig.url}/pairings", json={"kind": "export-worker"})
    assert response.status_code == 201, response.text
    code, made = response.json()["code"], response.json()["pairing"]
    keys_file = tmp_path / "processor-keys.json"
    async with served(app) as origin:
        process = await asyncio.create_subprocess_exec(
            sys.executable,
            "-m",
            "yggdrasil_processor.export.cli",
            "pair",
            code,
            "--url",
            origin,
            "--keys",
            str(keys_file),
            env={**os.environ},
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        shown: dict[str, Any] = {}
        for _ in range(300):
            shown = (await rig.admin.get(f"{rig.url}/pairings/{made['id']}")).json()
            if shown["status"] == "entered" or process.returncode is not None:
                break
            await asyncio.sleep(0.1)
        assert shown["status"] == "entered", shown
        assert base64.b64decode(shown["descriptorBytes"]) == WORKER_DESCRIPTOR.read_bytes()
        keys = ProcessorKeys.load(keys_file)
        assert shown["publicKeys"] == keys.public_keys()

        worker_id = str(uuid.uuid7())
        descriptor = WORKER_DESCRIPTOR.read_bytes()
        registered = await rig.admin.post(
            f"{rig.url}/export-workers",
            json={
                "descriptor": json.loads(descriptor),
                "descriptorBytes": b64(descriptor),
                "publicKeys": keys.public_keys(),
                "signed": rig.lab.data.ring.sign(
                    "processor",
                    processorId=worker_id,
                    entryId="export",
                    descriptorSha256=hashlib.sha256(descriptor).digest(),
                    x25519=keys.x25519,
                    ed25519=keys.ed25519,
                    access="per-job",
                ),
            },
        )
        assert registered.status_code == 201, registered.text
        root = await rig.root()
        done = await rig.admin.post(
            f"{rig.url}/pairings/{made['id']}/complete",
            json={"processor": worker_id, "root": b64(root)},
        )
        assert done.status_code == 200, done.text
        out, err = await asyncio.wait_for(process.communicate(), 60)
        assert process.returncode == 0, err.decode()
        printed = out.decode().split()
        assert printed[:2] == ["ygg-export-worker", "run"]
        settings = dict(zip(printed[2::2], printed[3::2], strict=True))
        assert settings["--processor"] == worker_id
        assert settings["--root"] == root.hex()
        token_file = Path(settings["--token-file"])
        assert (await asyncio.to_thread(token_file.stat)).st_mode & 0o077 == 0
        checked = await asyncio.create_subprocess_exec(
            sys.executable,
            "-m",
            "yggdrasil_processor.export.cli",
            "check",
            *[arg for pair_ in settings.items() for arg in pair_],
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        out, err = await checked.communicate()
        assert checked.returncode == 0, err.decode()
        assert json.loads(out)["exportWorker"] == worker_id
