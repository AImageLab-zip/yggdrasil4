"""The processor API, part I: registration, tokens, context, jobs and leases.

Every request a test sends to the processor API and every response it gets back is validated
against `specs/processor/api/` (the contract tests). The processor side is played with the SDK's
`yggdrasil_processor.crypto`: it opens its grants and wraps as the processor SDK does.
"""

import asyncio
import base64
import hashlib
import json
import os
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
import pytest
from conftest import WEB_ORIGIN, ClientFactory, NewProject, SignIn
from signing import SIGNERS, Identity, b64, job_statement
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import TASKS, Lab, lab, manifest_text, member  # noqa: F401
from test_data import data  # noqa: F401
from test_manifests import publication
from test_members import Keyring, Member, replay
from test_projects import problem_type

from ygg_api import contracts
from ygg_api.auth.models import User
from ygg_api.processors.expiry import expire_leases
from ygg_api.processors.models import Job, JobStatus, Processor, ProcessorClaimTime
from ygg_api.projects.models import Project
from yggdrasil_processor.crypto import (
    ChainEntry,
    EpochWrap,
    ProcessorClaim,
    decode_record,
    open_epoch_chain,
    open_key,
    open_small_object,
    replay_log,
    seal_key,
    seal_small_object,
    sign_processor_claim,
    verify_epoch_record,
)

FIXTURES = contracts.SPECS_DIR / "fixtures/processor/descriptor-v1/valid"
THRESHOLD: dict[str, Any] = json.loads((FIXTURES / "threshold.json").read_text(encoding="utf-8"))
FULL: dict[str, Any] = {**THRESHOLD, "id": "org.example.full", "access": "full-project"}
PICKY: dict[str, Any] = {
    **THRESHOLD,
    "id": "org.example.picky",
    "inputs": {
        **THRESHOLD["inputs"],
        "annotations": [{"type": "ygg.classification.single@1", "status": ["submitted"]}],
    },
}
FOREGROUND = {"id": "foreground", "name": "Foreground", "color": "#30A46C"}
PROCESSORS = [
    {
        "id": "threshold",
        "trigger": "manual",
        "access": "per-job",
        "outputs": [{"output": "mask", "task": "mask"}],
    },
    {"id": "full", "trigger": "manual", "access": "full-project"},
    {"id": "picky", "trigger": "on-upload", "access": "per-job"},
]
VERSION = 3
"""The manifest version that enables the processors (`lab` publishes 2)."""


def valid(payload: str, body: Any) -> None:
    """``body`` validates against the processor API payload schema."""
    check = contracts.validator(f"urn:ygg:schema:processor:api:{payload}:1")
    errors = [f"{list(e.absolute_path)}: {e.message}" for e in check.iter_errors(body)]
    assert errors == [], errors


def processors_manifest(version: int = VERSION, processors: list[Any] = PROCESSORS) -> str:
    document = json.loads(manifest_text(version, with_foreground(TASKS)))
    document["processors"] = processors
    return json.dumps(document)


def with_foreground(tasks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """``tasks`` with the label the threshold descriptor's output writes on the mask task."""
    return [
        {**task, "config": {"labels": [*task["config"]["labels"], FOREGROUND]}}
        if task["id"] == "mask"
        else task
        for task in tasks
    ]


@dataclass
class Proc:
    """A processor's side: its keys, token and an HTTP client without cookies or `Origin`."""

    id: str
    token: str
    keys: Identity
    http: httpx2.AsyncClient

    @property
    def url(self) -> str:
        return f"/v1/processors/{self.id}"

    def headers(self, token: str | None = None) -> dict[str, str]:
        return {"Authorization": f"Bearer {token or self.token}"}

    async def get(self, path: str, token: str | None = None, **params: Any) -> httpx2.Response:
        return await self.http.get(f"{self.url}{path}", headers=self.headers(token), params=params)

    async def post(
        self, path: str, body: Any = None, *, payload: str | None = None, token: str | None = None
    ) -> httpx2.Response:
        if payload is not None:
            valid(payload, body)
        return await self.http.post(f"{self.url}{path}", headers=self.headers(token), json=body)

    async def claim(self, wait: int = 0) -> dict[str, Any] | None:
        response = await self.post("/jobs:claim", {"wait": wait}, payload="claim-request")
        if response.status_code == 204:
            return None
        assert response.status_code == 200, response.text
        lease: dict[str, Any] = response.json()
        valid("lease", lease)
        return lease

    async def beat(self, lease: dict[str, Any], status: str | None = None) -> httpx2.Response:
        body: dict[str, Any] = {"lease": lease["lease"]}
        if status:
            body["status"] = status
        response = await self.post(
            f"/jobs/{lease['job']}:heartbeat", body, payload="heartbeat-request"
        )
        if response.status_code == 200:
            valid("heartbeat-response", response.json())
        return response

    def opened(self, object_id: str, sealed: str, epoch: int = 1) -> bytes:
        """A key granted to this processor."""
        return open_key(
            bytes(self.keys.encryption),
            base64.b64decode(sealed),
            purpose="object-key-grant",
            subject_id=object_id,
            epoch=epoch,
        )


@dataclass
class Bench:
    """`lab` with the processor manifest published and a processor-side HTTP factory."""

    lab: Lab
    make_client: ClientFactory
    sessionmaker: async_sessionmaker[AsyncSession]
    stack: AsyncExitStack

    @property
    def ring(self) -> Keyring:
        return self.lab.data.ring

    @property
    def url(self) -> str:
        return self.lab.url

    @property
    def admin(self) -> httpx2.AsyncClient:
        return self.lab.admin

    def registration(
        self,
        entry: str = "threshold",
        descriptor: dict[str, Any] = THRESHOLD,
        access: str = "per-job",
        *,
        keys: Identity | None = None,
        processor_id: uuid.UUID | None = None,
        advance: bool = True,
        ring: Keyring | None = None,
        **record: Any,
    ) -> tuple[dict[str, Any], Identity, uuid.UUID]:
        keys = keys or Identity()
        processor_id = processor_id or uuid.uuid7()
        fields = {
            "processorId": str(processor_id),
            "entryId": entry,
            "descriptorSha256": hashlib.sha256(json.dumps(descriptor).encode()).digest(),
            "x25519": keys.x25519,
            "ed25519": keys.ed25519,
            "access": access,
            **record,
        }
        body = {
            "processor": entry,
            "descriptor": descriptor,
            "publicKeys": {"x25519": b64(keys.x25519), "ed25519": b64(keys.ed25519)},
            "access": access,
            "signed": (ring or self.ring).sign("processor", advance=advance, **fields),
        }
        return body, keys, processor_id

    async def register(
        self, entry: str = "threshold", descriptor: dict[str, Any] = THRESHOLD, **kwargs: Any
    ) -> Proc:
        body, keys, processor_id = self.registration(entry, descriptor, **kwargs)
        valid("registration-request", body)
        response = await self.admin.post(f"{self.url}/processors", json=body)
        assert response.status_code == 201, response.text
        registered = response.json()
        valid("registration-response", registered)
        assert registered["processor"]["id"] == str(processor_id)
        http = await self.stack.enter_async_context(self.make_client(origin=None))
        if registered["processor"]["access"] == "full-project":
            self.ring.recipients[processor_id] = keys.x25519
        return Proc(str(processor_id), registered["token"], keys, http)

    async def refused(self, body: dict[str, Any]) -> httpx2.Response:
        response = await self.admin.post(f"{self.url}/processors", json=body)
        assert response.status_code >= 400, response.text
        await self.ring.resync()
        return response

    async def series_with_assets(self, count: int = 2, site: int = 0) -> tuple[str, list[str]]:
        tree = await self.lab.tree(site)
        assets = [await self.lab.asset(tree.series[0]) for _ in range(count)]
        return tree.series[0], assets

    def job(
        self,
        proc: Proc,
        targets: list[str],
        objects: list[str] | None,
        *,
        epoch: int = 1,
        parameters: bytes | None = b'{"threshold":300}',
        kind: str = "series",
        job_id: str | None = None,
        signer: Member | None = None,
    ) -> dict[str, Any]:
        """A job create request as a member's client makes it, with its signed statement (YGG1
        1.3 §6.3), by the ring's admin unless ``signer``."""
        body: dict[str, Any] = {
            "id": job_id or str(uuid.uuid7()),
            "processor": proc.id,
            "targets": [{"kind": kind, "id": target} for target in targets],
        }
        if objects is not None:
            body["grants"] = [
                {
                    "object": object_id,
                    "epoch": epoch,
                    "key": b64(
                        seal_key(
                            proc.keys.x25519,
                            os.urandom(32),
                            purpose="object-key-grant",
                            subject_id=object_id,
                            epoch=epoch,
                        )
                    ),
                }
                for object_id in objects
            ]
        if parameters is not None:
            parameters_id, key = str(uuid.uuid7()), os.urandom(32)
            body["parameters"] = {
                "id": parameters_id,
                "epoch": self.ring.epoch,
                "key": b64(
                    seal_key(
                        proc.keys.x25519,
                        key,
                        purpose="object-key-grant",
                        subject_id=parameters_id,
                        epoch=self.ring.epoch,
                    )
                ),
                "ciphertext": b64(
                    seal_small_object(
                        key, parameters, object_type="job-parameters", object_id=parameters_id
                    )
                ),
            }
        return self.signed(body, signer)

    def signed(self, body: dict[str, Any], signer: Member | None = None) -> dict[str, Any]:
        """``body`` with its statement signed again (after a test changed it)."""
        setup = self.ring.setup
        root = setup.log.root
        assert root is not None
        identity, signer_id = (
            (setup.identity, setup.admin_id) if signer is None else (signer.identity, signer.id)
        )
        return {**body, "statement": job_statement(identity, signer_id, root, body)}

    async def create(
        self, body: dict[str, Any], http: httpx2.AsyncClient | None = None
    ) -> httpx2.Response:
        valid("job-create-request", body)
        response = await (http or self.admin).post(f"{self.url}/jobs", json=body)
        if response.status_code == 201:
            valid("job", response.json())
        return response

    async def queued(self, proc: Proc, targets: list[str], objects: list[str] | None) -> str:
        response = await self.create(self.job(proc, targets, objects))
        assert response.status_code == 201, response.text
        return str(response.json()["id"])

    async def expire(self, job_id: str) -> None:
        """Move the job's lease into the past, as if heartbeats had stopped."""
        async with self.sessionmaker() as db:
            await db.execute(
                update(Job)
                .where(Job.id == uuid.UUID(job_id))
                .values(lease_expires_at=datetime.now(UTC) - timedelta(seconds=1))
            )
            await db.commit()

    async def run_expiry(self) -> tuple[int, int]:
        async with self.sessionmaker() as db:
            counts = await expire_leases(db)
            await db.commit()
        return counts

    async def actions(self) -> list[str]:
        events = (await self.admin.get(f"{self.url}/audit", params={"limit": 1000})).json()
        return [event["action"] for event in events]


@pytest.fixture
async def bench(
    lab: Lab,  # noqa: F811
    make_client: ClientFactory,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> AsyncIterator[Bench]:
    async with AsyncExitStack() as stack:
        published = await lab.admin.post(
            f"{lab.url}/manifests", json=publication(lab.data.ring.setup, processors_manifest())
        )
        assert published.status_code == 201, published.text
        # Connecting processors that the catalog does not offer is a superadmin's (owner
        # decision of 29 November 2026): the bench's admin is one, as an operator would be.
        await superadmin_of(sessionmaker, lab.admin)
        yield Bench(lab, make_client, sessionmaker, stack)


async def superadmin_of(
    sessionmaker: async_sessionmaker[AsyncSession], http: httpx2.AsyncClient, on: bool = True
) -> None:
    """Makes the account behind ``http`` a superadmin (or not)."""
    user_id, _ = SIGNERS[id(http)]
    async with sessionmaker() as db:
        await db.execute(update(User).where(User.id == user_id).values(is_superadmin=on))
        await db.commit()


# --- Registration and tokens ------------------------------------------------------------------


async def test_registration_tokens_and_revocation(bench: Bench) -> None:
    proc = await bench.register()
    context = await proc.get("/context")
    assert context.status_code == 200, context.text
    valid("context", context.json())
    assert "wrap" not in context.json()

    listed = (await bench.admin.get(f"{bench.url}/processors")).json()
    assert [(p["id"], p["processor"], p["status"], p["holdsKey"]) for p in listed] == [
        (proc.id, "threshold", "active", False)
    ]
    assert listed[0]["descriptor"] == {"id": "ygg.threshold", "version": "1.0.0"}
    assert listed[0]["descriptorDocument"] == THRESHOLD
    viewer = await bench.lab.annotator.http.get(f"{bench.url}/processors/{proc.id}")
    assert viewer.status_code == 200
    state = await bench.ring.state()
    assert state.processors[proc.id].access == "per-job"

    # No token, a malformed one, an unknown one: 401. Another processor's path: 403.
    no_token = await proc.http.get(f"{proc.url}/context")
    assert (no_token.status_code, problem_type(no_token)) == (401, "invalid-token")
    assert no_token.headers["www-authenticate"] == "Bearer"
    unknown = await proc.get("/context", token="yggp_" + "x" * 43)
    assert (unknown.status_code, problem_type(unknown)) == (401, "invalid-token")
    other = await bench.register()
    crossed = await proc.http.get(f"{other.url}/context", headers=proc.headers())
    assert (crossed.status_code, problem_type(crossed)) == (403, "forbidden")

    # Rotation: the old token stops at once.
    rotated = await bench.admin.post(f"{bench.url}/processors/{proc.id}/token")
    assert rotated.status_code == 200, rotated.text
    valid("token-response", rotated.json())
    fresh = rotated.json()["token"]
    stale = await proc.get("/context")
    assert (stale.status_code, problem_type(stale)) == (401, "invalid-token")
    assert (await proc.get("/context", token=fresh)).status_code == 200
    proc.token = fresh

    # Only admins manage processors.
    denied = await bench.lab.annotator.http.post(f"{bench.url}/processors/{proc.id}/token")
    assert (denied.status_code, problem_type(denied)) == (403, "forbidden")

    # Revocation: instant, final, and its open jobs are cancelled.
    series, assets = await bench.series_with_assets()
    job_id = await bench.queued(proc, [series], [series, *assets])
    revoked = await bench.admin.delete(f"{bench.url}/processors/{proc.id}/token")
    assert revoked.status_code == 204
    gone = await proc.get("/context")
    assert (gone.status_code, problem_type(gone)) == (401, "invalid-token")
    job = (await bench.admin.get(f"{bench.url}/jobs/{job_id}")).json()
    assert job["status"] == "cancelled"
    again = await bench.admin.post(f"{bench.url}/processors/{proc.id}/token")
    assert (again.status_code, problem_type(again)) == (409, "processor-revoked")
    assert (await bench.admin.delete(f"{bench.url}/processors/{proc.id}/token")).status_code == 204
    revoked_row = (await bench.admin.get(f"{bench.url}/processors/{proc.id}")).json()
    assert revoked_row["status"] == "revoked" and revoked_row["revokedAt"]
    refused = await bench.create(bench.job(proc, [series], [series, *assets]))
    assert (refused.status_code, problem_type(refused)) == (409, "processor-revoked")

    actions = await bench.actions()
    for action in ("processor.register", "processor.token", "processor.revoke"):
        assert action in actions


async def test_registration_is_checked(bench: Bench, sessionmaker: Any) -> None:
    body, _, _ = bench.registration("nowhere")
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "not-in-pipeline")

    body, _, _ = bench.registration("threshold", access="full-project")
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "access-mismatch")

    body, _, _ = bench.registration("full", THRESHOLD, access="full-project")
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "access-mismatch")

    body, _, _ = bench.registration("threshold", {**THRESHOLD, "triggers": ["on-upload"]})
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "unsupported-trigger")

    retyped = {**THRESHOLD, "outputs": [{"id": "mask", "type": "ygg.value.number@1"}]}
    body, _, _ = bench.registration("threshold", retyped)
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "invalid-binding")

    relabeled = {**THRESHOLD, "outputs": [{**THRESHOLD["outputs"][0], "labels": ["canal"]}]}
    body, _, _ = bench.registration("threshold", relabeled)
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "missing-labels")
    assert "canal" in response.json()["detail"]

    body, _, _ = bench.registration("threshold", {**THRESHOLD, "version": "one"})
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "descriptor-invalid")
    assert response.json()["errors"][0]["pointer"] == "/body/descriptor/version"

    # Frame results (1.55.0) follow an object through a video: refused on a processor of volumes.
    tracker = {
        **THRESHOLD,
        "triggers": ["interactive"],
        "interaction": {"mode": "segment", "prompts": ["point", "box"], "result": "frames"},
    }
    body, _, _ = bench.registration("threshold", tracker)
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "descriptor-invalid")

    body, _, _ = bench.registration("threshold", entryId="picky")
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "record-rejected")

    # A member's user ID as a registration ID: the log itself refuses it since YGG1 1.3 (one ID
    # namespace per log, review finding R1-M2), before the server's own check (409 `id-taken`).
    body, _, _ = bench.registration("threshold", processor_id=bench.lab.annotator.id)
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "record-rejected")

    bench.registration()  # signed but never sent: this client's head runs ahead of the log
    stale, _, _ = bench.registration()
    response = await bench.refused(stale)
    assert (response.status_code, problem_type(response)) == (409, "log-conflict")

    async with sessionmaker() as db:
        await db.execute(
            update(Project).where(Project.id == bench.ring.setup.id).values(quota_processors=1)
        )
        await db.commit()
    await bench.register()
    body, _, _ = bench.registration()
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (409, "processor-quota")

    annotator = await bench.lab.annotator.http.post(f"{bench.url}/processors", json=body)
    assert annotator.status_code == 403


async def test_descriptor_bytes(bench: Bench) -> None:
    """The exact descriptor bytes are checked against the signed hash and the parsed
    descriptor, stored, and served to members, who check what they display."""
    exact = json.dumps(THRESHOLD).encode()
    body, _, _ = bench.registration()
    body["descriptorBytes"] = b64(json.dumps(THRESHOLD, indent=2).encode())
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "record-rejected")

    other = json.dumps({**THRESHOLD, "name": "Other"}).encode()
    body, _, _ = bench.registration(descriptorSha256=hashlib.sha256(other).digest())
    body["descriptorBytes"] = b64(other)
    response = await bench.refused(body)
    assert (response.status_code, problem_type(response)) == (422, "descriptor-invalid")
    assert response.json()["errors"][0]["pointer"] == "/body/descriptorBytes"

    body, _, processor_id = bench.registration()
    body["descriptorBytes"] = b64(exact)
    valid("registration-request", body)
    response = await bench.admin.post(f"{bench.url}/processors", json=body)
    assert response.status_code == 201, response.text
    listed = (await bench.lab.annotator.http.get(f"{bench.url}/processors")).json()
    served = {p["id"]: p["descriptorBytes"] for p in listed}
    assert served[str(processor_id)] == b64(exact)
    # Registrations without the bytes serve null: members' clients cannot check them.
    await bench.register("full", FULL, access="full-project")
    listed = (await bench.admin.get(f"{bench.url}/processors")).json()
    assert [p["descriptorBytes"] for p in listed if p["processor"] == "full"] == [None]


# --- Context and log --------------------------------------------------------------------------


async def test_context_log_and_full_project_wrap(bench: Bench) -> None:
    proc = await bench.register("full", FULL, access="full-project")
    detail = (await bench.admin.get(f"{bench.url}/processors/{proc.id}")).json()
    assert detail["holdsKey"] is False
    no_key = await bench.create(bench.job(proc, [(await bench.series_with_assets())[0]], None))
    assert (no_key.status_code, problem_type(no_key)) == (409, "processor-not-keyed")

    wrap = bench.ring.wrap(proc.keys.x25519)
    shared = await bench.admin.post(f"{bench.url}/processors/{proc.id}/wrap", json=wrap)
    assert shared.status_code == 200, shared.text
    assert shared.json()["holdsKey"] is True
    stale = await bench.admin.post(
        f"{bench.url}/processors/{proc.id}/wrap", json={**wrap, "epoch": 2}
    )
    assert (stale.status_code, problem_type(stale)) == (409, "stale-epoch")

    # The processor replays the log from seq 1, finds its own record, checks the epoch record
    # and opens its wrap through the chain.
    entries: list[dict[str, Any]] = []
    after = 0
    while True:
        page = await proc.get("/log", after=after)
        assert page.status_code == 200
        valid("signed-log", page.json())
        entries += page.json()["entries"]
        if "next" not in page.json():
            break
        after = page.json()["next"]
    assert [entry["seq"] for entry in entries] == list(range(1, len(entries) + 1))
    state = replay_log(
        str(bench.ring.setup.id),
        [
            (base64.b64decode(e["signed"]["record"]), base64.b64decode(e["signed"]["signature"]))
            for e in entries
        ],
    )
    assert state.processors[proc.id].x25519 == proc.keys.x25519
    assert (await proc.get("/log", after=len(entries))).json() == {"entries": []}

    context = (await proc.get("/context")).json()
    valid("context", context)
    assert context["processor"]["access"] == "full-project"
    assert context["manifest"]["version"] == VERSION
    assert context["manifest"]["document"]["processors"] == PROCESSORS
    # The exact text the signed log hashes (review finding G2-M6).
    text = context["manifest"]["text"]
    assert state.manifests[VERSION] == hashlib.sha256(text.encode()).digest()
    assert json.loads(text) == context["manifest"]["document"]
    epoch = verify_epoch_record(state, base64.b64decode(context["epoch"]["signed"]["record"]))
    assert base64.b64decode(context["epoch"]["publicKey"]) == epoch.public_key
    keys = open_epoch_chain(
        str(bench.ring.setup.id),
        bytes(proc.keys.encryption),
        EpochWrap(
            context["wrap"]["epoch"],
            base64.b64decode(context["wrap"]["key"]),
            [ChainEntry(c["epoch"], base64.b64decode(c["key"])) for c in context["wrap"]["chain"]],
        ),
        state.epochs,
    )
    assert keys[1].private_key == bytes(bench.ring.epochs[1])

    # A rotation must wrap to it too; afterwards its context carries the new wrap and chain.
    without = bench.ring.rotation(advance=False)
    without["wraps"] = [w for w in without["wraps"] if w["recipientId"] != proc.id]
    refused = await bench.admin.post(f"{bench.url}/epochs", json=without)
    assert (refused.status_code, problem_type(refused)) == (422, "wrap-recipients")
    await bench.ring.resync()
    await bench.ring.rotate()
    rotated = (await proc.get("/context")).json()
    valid("context", rotated)
    assert rotated["epoch"]["epoch"] == 2
    assert (rotated["wrap"]["epoch"], [c["epoch"] for c in rotated["wrap"]["chain"]]) == (2, [1])
    record = decode_record(base64.b64decode(rotated["epoch"]["signed"]["record"]))
    assert (record.type, record.int_field("epoch")) == ("epoch", 2)


# --- Jobs -------------------------------------------------------------------------------------


async def test_job_lifecycle(bench: Bench) -> None:
    proc = await bench.register()
    series, assets = await bench.series_with_assets()
    body = bench.job(proc, [series], [series, *assets])
    created = await bench.create(body)
    assert created.status_code == 201, created.text
    job = created.json()
    assert (job["status"], job["processor"], job["outputs"]) == ("queued", proc.id, [])
    assert job["targets"] == [{"kind": "series", "id": series}]

    lease = await proc.claim()
    assert lease is not None
    assert (lease["job"], lease["epoch"], lease["manifestVersion"]) == (job["id"], 1, VERSION)
    assert lease["heartbeatSeconds"] == 30
    assert lease["outputs"] == [{"output": "mask", "task": f"mask@{VERSION}"}]
    # Before the project's first pipeline version, a lease names none (1.64.0).
    assert "pipelineVersion" not in lease
    assert lease["targets"] == job["targets"]
    kinds = {obj["id"]: obj for obj in lease["objects"]}
    assert set(kinds) == {series, *assets}
    assert kinds[series]["kind"] == "series" and kinds[series]["modality"] == "ygg.volume@1"
    grants = {grant["object"]: grant["key"] for grant in body["grants"]}
    for object_id, obj in kinds.items():
        assert obj["key"] == {"epoch": 1, "grant": grants[object_id]}
        assert len(proc.opened(object_id, obj["key"]["grant"])) == 32
    asset = kinds[assets[0]]
    assert (asset["parent"], asset["chunkSize"]) == (series, 65536)
    async with httpx2.AsyncClient() as http:
        downloaded = await http.get(asset["url"], headers={"Range": "bytes=0-36"})
    assert downloaded.status_code == 206 and len(downloaded.content) == 37
    parameters = lease["parameters"]
    key = proc.opened(parameters["id"], parameters["key"])
    plain = open_small_object(
        key,
        base64.b64decode(parameters["ciphertext"]),
        object_type="job-parameters",
        object_id=parameters["id"],
    )
    assert plain == b'{"threshold":300}'

    assert await proc.claim() is None
    early = await proc.post(
        f"/jobs/{job['id']}:complete", {"lease": lease["lease"]}, payload="complete-request"
    )
    assert (early.status_code, problem_type(early)) == (409, "job-status")
    running = await proc.beat(lease, "running")
    assert running.json()["status"] == "running"
    renewed = datetime.fromisoformat(running.json()["expires"])
    assert renewed > datetime.fromisoformat(lease["expires"])
    uploading = await proc.beat(lease, "uploading")
    assert uploading.json()["status"] == "uploading"
    backwards = await proc.beat(lease, "running")
    assert (backwards.status_code, problem_type(backwards)) == (409, "job-status")
    assert (await proc.beat(lease)).json()["status"] == "uploading"
    listed = (await bench.admin.get(f"{bench.url}/jobs")).json()["items"]
    assert [(item["id"], item["status"]) for item in listed] == [(job["id"], "uploading")]

    done = await proc.post(
        f"/jobs/{job['id']}:complete", {"lease": lease["lease"]}, payload="complete-request"
    )
    assert done.status_code == 200, done.text
    valid("job", done.json())
    assert done.json()["status"] == "succeeded"
    repeated = await proc.post(f"/jobs/{job['id']}:complete", {"lease": lease["lease"]})
    assert (repeated.status_code, repeated.json()) == (200, done.json())
    after = await proc.beat(lease)
    assert (after.status_code, problem_type(after)) == (409, "lease-lost")
    wrong = await proc.post(f"/jobs/{job['id']}:complete", {"lease": str(uuid.uuid7())})
    assert (wrong.status_code, problem_type(wrong)) == (409, "lease-lost")

    detail = (await bench.admin.get(f"{bench.url}/jobs/{job['id']}")).json()
    assert detail["createdBy"] == str(bench.ring.setup.admin_id)
    assert {(i["kind"], i["id"], i["granted"]) for i in detail["inputs"]} == {
        ("series", series, True),
        *(("asset", a, True) for a in assets),
    }
    actions = await bench.actions()
    tail = [a for a in actions if a.startswith("job.")]
    assert tail == ["job.create", "job.grant", "job.claim", "job.complete"]


async def test_job_creation_is_checked(bench: Bench, sign_in: SignIn) -> None:
    proc = await bench.register()
    series, assets = await bench.series_with_assets()
    everything = [series, *assets]

    missing = await bench.create(bench.job(proc, [series], [series, assets[0]]))
    assert (missing.status_code, problem_type(missing)) == (422, "grants-missing")
    _, other_assets = await bench.series_with_assets(1)
    extra = await bench.create(bench.job(proc, [series], [*everything, other_assets[0]]))
    assert (extra.status_code, problem_type(extra)) == (422, "grant-unexpected")
    assert extra.json()["errors"][0]["pointer"] == "/body/grants/3/object"
    doubled = bench.job(proc, [series], everything)
    doubled["grants"].append(doubled["grants"][0])
    duplicate = await bench.create(doubled)
    assert (duplicate.status_code, problem_type(duplicate)) == (422, "duplicate-grant")
    stale = await bench.create(bench.job(proc, [series], everything, epoch=2))
    assert (stale.status_code, problem_type(stale)) == (409, "stale-grant")
    none = await bench.create(bench.job(proc, [series], None))
    assert (none.status_code, problem_type(none)) == (422, "grants-required")
    patient = await bench.create(bench.job(proc, [str(uuid.uuid7())], [], kind="patient"))
    assert (patient.status_code, problem_type(patient)) == (422, "invalid-target")
    unknown = await bench.create(bench.job(proc, [str(uuid.uuid7())], []))
    assert (unknown.status_code, problem_type(unknown)) == (422, "unknown-target")
    mri = await bench.lab.tree(plugin="ygg.image2d@1", modality="photo")
    photo = await bench.create(bench.job(proc, [mri.series[0]], [mri.series[0]]))
    assert (photo.status_code, problem_type(photo)) == (422, "invalid-target")
    scoped_series, scoped_assets = await bench.series_with_assets(1, site=1)
    mixed = await bench.create(
        bench.job(proc, [series, scoped_series], [*everything, scoped_series, *scoped_assets])
    )
    assert (mixed.status_code, problem_type(mixed)) == (422, "mixed-sites")
    unknown_processor = bench.job(proc, [series], everything)
    unknown_processor["processor"] = str(uuid.uuid7())
    refused = await bench.create(unknown_processor)
    assert (refused.status_code, problem_type(refused)) == (422, "unknown-processor")

    body = bench.job(proc, [series], everything)
    body["parameters"]["epoch"] = 2
    stale_parameters = await bench.create(body)
    assert (stale_parameters.status_code, problem_type(stale_parameters)) == (409, "stale-epoch")

    # Annotators run processors only with the flag; site-scoped ones only in their site.
    plain = await bench.create(bench.job(proc, [series], everything), bench.lab.annotator.http)
    assert (plain.status_code, problem_type(plain)) == (403, "forbidden")
    runner = await member(bench.lab.data, sign_in, flags={"canRunProcessors": True})
    allowed = await bench.create(bench.job(proc, [series], everything, signer=runner), runner.http)
    assert allowed.status_code == 201, allowed.text
    scoped = await member(
        bench.lab.data, sign_in, flags={"canRunProcessors": True}, siteId=bench.lab.data.sites[1]
    )
    hidden = await bench.create(bench.job(proc, [series], everything, signer=scoped), scoped.http)
    assert (hidden.status_code, problem_type(hidden)) == (422, "unknown-target")
    own = await bench.create(
        bench.job(proc, [scoped_series], [scoped_series, *scoped_assets], signer=scoped),
        scoped.http,
    )
    assert own.status_code == 201, own.text

    # Site-scoped members list only their site's jobs.
    mine = (await scoped.http.get(f"{bench.url}/jobs")).json()["items"]
    assert [item["id"] for item in mine] == [own.json()["id"]]
    assert (await scoped.http.get(f"{bench.url}/jobs/{allowed.json()['id']}")).status_code == 404
    everyone = (await bench.admin.get(f"{bench.url}/jobs")).json()["items"]
    assert [item["id"] for item in everyone] == [own.json()["id"], allowed.json()["id"]]
    first = (await bench.admin.get(f"{bench.url}/jobs", params={"limit": 1})).json()
    second = (
        await bench.admin.get(f"{bench.url}/jobs", params={"limit": 1, "after": first["next"]})
    ).json()
    assert [first["items"][0]["id"], second["items"][0]["id"]] == [
        own.json()["id"],
        allowed.json()["id"],
    ]
    assert second["next"] is None
    queued = await bench.admin.get(f"{bench.url}/jobs", params={"status": "succeeded"})
    assert queued.json()["items"] == []

    full = await bench.register("full", FULL, access="full-project")
    granted = await bench.create(bench.job(full, [series], everything))
    assert (granted.status_code, problem_type(granted)) == (422, "grants-not-allowed")


async def test_required_annotations_and_full_project_keys(bench: Bench) -> None:
    picky = await bench.register("picky", PICKY)
    series, assets = await bench.series_with_assets(1)
    lacking = await bench.create(bench.job(picky, [series], [series, *assets]))
    assert (lacking.status_code, problem_type(lacking)) == (422, "missing-annotation")
    draft = await bench.lab.annotate(bench.lab.annotator.http, "finding", "series", series)
    still = await bench.create(bench.job(picky, [series], [series, *assets]))
    assert problem_type(still) == "missing-annotation"
    submitted = await bench.lab.status(bench.lab.annotator.http, draft, "submitted")
    assert submitted.status_code == 200, submitted.text
    annotation = draft["id"]
    job = await bench.queued(picky, [series], [series, *assets, annotation])
    lease = await picky.claim()
    assert lease is not None and lease["job"] == job
    [found] = [obj for obj in lease["objects"] if obj["kind"] == "annotation"]
    assert found["envelope"]["id"] == annotation
    assert (found["envelope"]["status"], found["envelope"]["revision"]) == ("submitted", 1)
    assert found["envelope"]["task"] == "finding@2"
    valid_envelope = contracts.validator("urn:ygg:schema:annotation:envelope:1")
    assert list(valid_envelope.iter_errors(found["envelope"])) == []
    assert found["key"]["epoch"] == 1

    # Full-project access gets no grants: it derives member-written keys itself.
    full = await bench.register("full", FULL, access="full-project")
    shared = await bench.admin.post(
        f"{bench.url}/processors/{full.id}/wrap", json=bench.ring.wrap(full.keys.x25519)
    )
    assert shared.status_code == 200, shared.text
    full_job = await bench.queued(full, [series], None)
    full_lease = await full.claim()
    assert full_lease is not None and full_lease["job"] == full_job
    assert {obj["id"]: obj["key"] for obj in full_lease["objects"]} == {
        object_id: {"epoch": 1, "mode": "derived"} for object_id in (series, *assets)
    }
    detail = (await bench.admin.get(f"{bench.url}/jobs/{full_job}")).json()
    assert {item["granted"] for item in detail["inputs"]} == {False}
    assert [a for a in await bench.actions() if a.startswith("job.")][-2:] == [
        "job.create",
        "job.claim",
    ]


# --- Leases -----------------------------------------------------------------------------------


async def test_lease_expiry_requeues_then_expires(bench: Bench) -> None:
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    job_id = await bench.queued(proc, [series], [series, *assets])
    assert await bench.run_expiry() == (0, 0)

    leases = []
    for attempt in range(3):
        lease = await proc.claim()
        assert lease is not None and lease["job"] == job_id
        assert lease["lease"] not in leases
        leases.append(lease["lease"])
        assert (await proc.beat(lease, "running")).status_code == 200
        await bench.expire(job_id)
        lost = await proc.beat(lease)
        assert (lost.status_code, problem_type(lost)) == (409, "lease-lost")
        assert await bench.run_expiry() == ((1, 0) if attempt < 2 else (0, 1))
        status = (await bench.admin.get(f"{bench.url}/jobs/{job_id}")).json()["status"]
        assert status == ("queued" if attempt < 2 else "expired")
        stale = await proc.post(f"/jobs/{job_id}:fail", {"lease": lease["lease"]})
        assert (stale.status_code, problem_type(stale)) == (409, "lease-lost")
    assert await proc.claim() is None
    actions = [a for a in await bench.actions() if a.startswith("job.")]
    assert actions.count("job.requeue") == 2 and actions[-1] == "job.expire"


async def test_concurrent_claims_have_one_winner(bench: Bench) -> None:
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    job_id = await bench.queued(proc, [series], [series, *assets])
    results = await asyncio.gather(*(proc.claim(wait=1) for _ in range(4)))
    won = [result for result in results if result is not None]
    assert len(won) == 1 and won[0]["job"] == job_id


async def test_client_chosen_job_id(bench: Bench) -> None:
    """YGG1 1.2: a client may choose the job's ID, which its `bound-job-parameters` bind."""
    proc = await bench.register()
    series, assets = await bench.series_with_assets()
    job_id = str(uuid.uuid7())
    created = await bench.create(bench.job(proc, [series], [series, *assets], job_id=job_id))
    assert created.status_code == 201, created.text
    assert created.json()["id"] == job_id
    again = await bench.create(bench.job(proc, [series], [series, *assets], job_id=job_id))
    assert (again.status_code, problem_type(again)) == (409, "id-taken")
    body = bench.job(proc, [series], [series, *assets]) | {"id": str(uuid.uuid4())}
    response = await bench.admin.post(f"{bench.url}/jobs", json=body)
    assert response.status_code == 422, response.text


async def test_waiting_claim_receives_a_new_job(bench: Bench) -> None:
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    waiting = asyncio.create_task(proc.claim(wait=10))
    await asyncio.sleep(0.3)
    job_id = await bench.queued(proc, [series], [series, *assets])
    lease = await asyncio.wait_for(waiting, 10)
    assert lease is not None and lease["job"] == job_id


async def test_token_scope(bench: Bench, new_project: NewProject, sign_in: SignIn) -> None:
    mine = await bench.register()
    theirs = await bench.register()
    series, assets = await bench.series_with_assets(1)
    job_id = await bench.queued(mine, [series], [series, *assets])

    # Another processor neither claims nor touches the job.
    assert await theirs.claim() is None
    lease = await mine.claim()
    assert lease is not None
    on_path = await theirs.http.post(
        f"{mine.url}/jobs/{job_id}:heartbeat",
        headers=theirs.headers(),
        json={"lease": lease["lease"]},
    )
    assert (on_path.status_code, problem_type(on_path)) == (403, "forbidden")
    own_path = await theirs.post(f"/jobs/{job_id}:heartbeat", {"lease": lease["lease"]})
    assert (own_path.status_code, problem_type(own_path)) == (404, "not-found")

    # A processor of another project sees nothing of this one.
    other = Keyring(await new_project())
    await other.rotate()
    await other.join(sign_in, role="admin")
    published = await other.admin.post(
        f"{other.url}/manifests",
        json=publication(other.setup, processors_manifest(1, [PROCESSORS[0]])),
    )
    assert published.status_code == 201, published.text
    await superadmin_of(bench.sessionmaker, other.admin)
    foreign_body, foreign_keys, foreign_id = bench.registration(ring=other)
    registered = await other.admin.post(f"{other.url}/processors", json=foreign_body)
    assert registered.status_code == 201, registered.text
    foreign = Proc(str(foreign_id), registered.json()["token"], foreign_keys, mine.http)
    assert await foreign.claim() is None
    beat = await foreign.post(f"/jobs/{job_id}:heartbeat", {"lease": lease["lease"]})
    assert (beat.status_code, problem_type(beat)) == (404, "not-found")
    stolen = await mine.http.get(f"{mine.url}/context", headers=foreign.headers())
    assert (stolen.status_code, problem_type(stolen)) == (403, "forbidden")
    context = (await foreign.get("/context")).json()
    assert context["processor"]["project"] == str(other.setup.id)

    # Rotated and revoked tokens are refused at once, mid-lease too.
    old = mine.token
    rotated = await bench.admin.post(f"{bench.url}/processors/{mine.id}/token")
    mine.token = rotated.json()["token"]
    stale = await mine.post(f"/jobs/{job_id}:heartbeat", {"lease": lease["lease"]}, token=old)
    assert (stale.status_code, problem_type(stale)) == (401, "invalid-token")
    assert (await mine.beat(lease, "running")).status_code == 200
    await bench.admin.delete(f"{bench.url}/processors/{mine.id}/token")
    revoked = await mine.beat(lease)
    assert (revoked.status_code, problem_type(revoked)) == (401, "invalid-token")


# --- Cancel and fail --------------------------------------------------------------------------


async def test_cancel_and_fail(bench: Bench, sign_in: SignIn) -> None:
    proc = await bench.register()
    runner = await member(bench.lab.data, sign_in, flags={"canRunProcessors": True})
    series, assets = await bench.series_with_assets(1)
    objects = [series, *assets]

    # The creator cancels; a processor holding the lease learns it from its heartbeat.
    job_id = await bench.queued(proc, [series], objects)
    created_by_runner = await bench.create(
        bench.job(proc, [series], objects, signer=runner), runner.http
    )
    runner_job = created_by_runner.json()["id"]
    lease = await proc.claim()
    assert lease is not None and lease["job"] == job_id
    foreign = await runner.http.post(f"{bench.url}/jobs/{job_id}:cancel")
    assert (foreign.status_code, problem_type(foreign)) == (403, "forbidden")
    cancelled = await bench.admin.post(f"{bench.url}/jobs/{job_id}:cancel")
    assert cancelled.status_code == 200, cancelled.text
    valid("job", cancelled.json())
    assert cancelled.json()["status"] == "cancelled"
    told = await proc.beat(lease)
    assert (told.status_code, told.json()["status"]) == (200, "cancelled")
    late = await proc.post(f"/jobs/{job_id}:complete", {"lease": lease["lease"]})
    assert (late.status_code, problem_type(late)) == (409, "lease-lost")
    twice = await bench.admin.post(f"{bench.url}/jobs/{job_id}:cancel")
    assert (twice.status_code, problem_type(twice)) == (409, "job-final")
    own = await runner.http.post(f"{bench.url}/jobs/{runner_job}:cancel")
    assert own.status_code == 200, own.text

    # Failure, with error details sealed to the current epoch.
    job_id = await bench.queued(proc, [series], objects)
    lease = await proc.claim()
    assert lease is not None and lease["job"] == job_id
    error = {
        "id": str(uuid.uuid7()),
        "content": {
            "epoch": 2,
            "sealedKey": b64(os.urandom(80)),
            "ciphertext": b64(os.urandom(64)),
            "signature": b64(os.urandom(64)),
        },
    }
    body = {"lease": lease["lease"], "error": error}
    mismatch = await proc.post(f"/jobs/{job_id}:fail", body, payload="fail-request")
    assert (mismatch.status_code, problem_type(mismatch)) == (409, "epoch-mismatch")
    body["error"]["content"]["epoch"] = 1
    failed = await proc.post(f"/jobs/{job_id}:fail", body, payload="fail-request")
    assert failed.status_code == 200, failed.text
    valid("job", failed.json())
    assert failed.json()["status"] == "failed"
    repeated = await proc.post(f"/jobs/{job_id}:fail", {"lease": lease["lease"]})
    assert (repeated.status_code, repeated.json()) == (200, failed.json())
    async with bench.sessionmaker() as db:
        stored = await db.get_one(Job, uuid.UUID(job_id))
        assert stored.error == error
    actions = await bench.actions()
    assert actions.count("job.cancel") == 2 and actions[-1] == "job.fail"


async def test_job_list_paging_and_filters(bench: Bench) -> None:
    """The jobs list pages newest first and filters by status, processor and creation time."""
    proc = await bench.register()
    other = await bench.register("full", FULL, access="full-project")
    wrapped = await bench.admin.post(
        f"{bench.url}/processors/{other.id}/wrap",
        json=bench.ring.wrap(other.keys.x25519),
    )
    assert wrapped.status_code == 200, wrapped.text
    series, assets = await bench.series_with_assets(1)
    objects = [series, *assets]
    ids = [await bench.queued(proc, [series], objects) for _ in range(5)]
    full_job = await bench.queued(other, [series], None)
    cancelled = await bench.admin.post(f"{bench.url}/jobs/{ids[1]}:cancel")
    assert cancelled.status_code == 200, cancelled.text
    # Spread the creation times: a day apart, oldest first.
    start = datetime(2026, 1, 1, tzinfo=UTC)
    async with bench.sessionmaker() as db:
        for day, job_id in enumerate([*ids, full_job]):
            await db.execute(
                update(Job)
                .where(Job.id == uuid.UUID(job_id))
                .values(created_at=start + timedelta(days=day))
            )
        await db.commit()

    async def listed(**params: Any) -> tuple[list[str], str | None]:
        response = await bench.admin.get(f"{bench.url}/jobs", params=params)
        assert response.status_code == 200, response.text
        page = response.json()
        return [item["id"] for item in page["items"]], page["next"]

    newest_first = [full_job, *reversed(ids)]
    # Pages of two, continued with `next` until the last.
    seen: list[str] = []
    cursor: str | None = None
    while True:
        page, cursor = await listed(limit=2, **({"after": cursor} if cursor else {}))
        seen.extend(page)
        if cursor is None:
            break
    assert seen == newest_first
    assert (await listed(processor=other.id))[0] == [full_job]
    assert (await listed(status="cancelled"))[0] == [ids[1]]
    both, _ = await listed(status=["cancelled", "queued"], processor=proc.id)
    assert both == list(reversed(ids))
    # Filters and paging together: queued jobs of `proc`, one a page.
    first, cursor = await listed(status="queued", processor=proc.id, limit=1)
    assert first == [ids[4]] and cursor is not None
    second, _ = await listed(status="queued", processor=proc.id, limit=1, after=cursor)
    assert second == [ids[3]]
    # `createdFrom` includes its time, `createdTo` excludes its own.
    window, _ = await listed(
        createdFrom=(start + timedelta(days=1)).isoformat(),
        createdTo=(start + timedelta(days=3)).isoformat(),
    )
    assert window == [ids[2], ids[1]]
    assert (await listed(createdFrom=(start + timedelta(days=9)).isoformat()))[0] == []
    naive = await bench.admin.get(
        f"{bench.url}/jobs", params={"createdFrom": "2026-01-01T00:00:00"}
    )
    assert (naive.status_code, problem_type(naive)) == (422, "validation")
    assert naive.json()["errors"][0]["pointer"] == "/query/createdFrom"
    unknown = await bench.admin.get(f"{bench.url}/jobs", params={"status": "sleeping"})
    assert unknown.status_code == 422


async def test_failed_jobs_marked_seen(bench: Bench) -> None:
    """Admins mark failed and expired jobs seen: the needs warning stops counting them, other
    jobs are left as they are, and a new failure counts again."""
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    objects = [series, *assets]
    failed, other_failed, expired, queued = [
        await bench.queued(proc, [series], objects) for _ in range(4)
    ]
    statuses = {failed: "failed", other_failed: "failed", expired: "expired"}
    async with bench.sessionmaker() as db:
        for job_id, status in statuses.items():
            await db.execute(
                update(Job).where(Job.id == uuid.UUID(job_id)).values(status=JobStatus(status))
            )
        await db.commit()
    project_id = str(bench.ring.setup.id)
    seen_url = f"{bench.url}/jobs:mark-seen"

    async def failed_jobs() -> int:
        response = await bench.admin.get("/v1/me/needs")
        assert response.status_code == 200, response.text
        [row] = [row for row in response.json() if row["projectId"] == project_id]
        return int(row["failedJobs"])

    async def job(job_id: str) -> dict[str, Any]:
        response = await bench.admin.get(f"{bench.url}/jobs/{job_id}")
        assert response.status_code == 200, response.text
        return dict(response.json())

    assert await failed_jobs() == 2
    before = await job(failed)
    assert before["seenAt"] is None

    # Only processors.manage marks them; a body names jobs or asks for all, not both.
    refused = await bench.lab.annotator.http.post(seen_url, json={"jobIds": [failed]})
    assert (refused.status_code, problem_type(refused)) == (403, "forbidden")
    for body in ({}, {"jobIds": [failed], "allFailed": True}):
        wrong = await bench.admin.post(seen_url, json=body)
        assert (wrong.status_code, problem_type(wrong)) == (422, "validation"), body

    # A queued job named with a failed one is left alone.
    marked = await bench.admin.post(seen_url, json={"jobIds": [failed, queued]})
    assert marked.status_code == 200, marked.text
    assert marked.json() == {"marked": 1, "more": False}
    after = await job(failed)
    assert after["seenAt"] is not None and after["updated"] == before["updated"]
    assert (await job(queued))["seenAt"] is None
    assert await failed_jobs() == 1
    listed = await bench.admin.get(f"{bench.url}/jobs", params={"seen": "true"})
    assert [item["id"] for item in listed.json()["items"]] == [failed]
    unseen = await bench.admin.get(f"{bench.url}/jobs", params={"seen": "false"})
    assert failed not in {item["id"] for item in unseen.json()["items"]}

    # Idempotent; "all" marks the other failed and the expired job.
    again = await bench.admin.post(seen_url, json={"jobIds": [failed]})
    assert again.json() == {"marked": 0, "more": False}
    every = await bench.admin.post(seen_url, json={"allFailed": True})
    assert every.json() == {"marked": 2, "more": False}
    assert await failed_jobs() == 0
    assert (await job(queued))["status"] == "queued"
    assert (await bench.actions()).count("job.seen") == 3

    # A new failure counts.
    async with bench.sessionmaker() as db:
        await db.execute(
            update(Job).where(Job.id == uuid.UUID(queued)).values(status=JobStatus.FAILED)
        )
        await db.commit()
    assert await failed_jobs() == 1


# --- Removal ----------------------------------------------------------------------------------


async def test_processor_removal(bench: Bench) -> None:
    per_job = await bench.register()
    series, assets = await bench.series_with_assets(1)
    job_id = await bench.queued(per_job, [series], [series, *assets])
    record = bench.ring.sign("removal", subjectId=per_job.id)
    removed = await bench.admin.post(f"{bench.url}/removals", json={"record": record})
    assert removed.status_code == 200, removed.text
    assert (removed.json()["id"], removed.json()["status"]) == (per_job.id, "revoked")
    assert (await per_job.get("/context")).status_code == 401
    job = (await bench.admin.get(f"{bench.url}/jobs/{job_id}")).json()
    assert job["status"] == "cancelled"
    state = await replay(bench.admin, bench.url)
    assert state.processors[per_job.id].active is False

    full = await bench.register("full", FULL, access="full-project")
    shared = await bench.admin.post(
        f"{bench.url}/processors/{full.id}/wrap", json=bench.ring.wrap(full.keys.x25519)
    )
    assert shared.status_code == 200
    record = bench.ring.sign("removal", advance=False, subjectId=full.id)
    unrotated = await bench.admin.post(f"{bench.url}/removals", json={"record": record})
    assert (unrotated.status_code, problem_type(unrotated)) == (422, "rotation-required")
    record = bench.ring.sign("removal", subjectId=full.id)
    del bench.ring.recipients[uuid.UUID(full.id)]
    rotation = bench.ring.rotation()
    gone = await bench.admin.post(
        f"{bench.url}/removals", json={"record": record, "rotation": rotation}
    )
    assert gone.status_code == 200, gone.text
    assert gone.json()["status"] == "revoked"
    async with bench.sessionmaker() as db:
        project = await db.get_one(Project, bench.ring.setup.id)
        assert project.epoch == 2
    assert (await bench.admin.get(f"{bench.url}/processors/{full.id}")).json()["holdsKey"] is False
    actions = await bench.actions()
    assert actions.count("processor.remove") == 2


async def test_revocation_audits_every_cancelled_job(bench: Bench) -> None:
    """Review finding L22: revoking a processor cancels its open jobs, each with its own
    `job.cancel` event by the admin who revoked it; jobs already final get none."""
    proc = await bench.register()
    series, assets = await bench.series_with_assets(1)
    objects = [series, *assets]
    queued = [await bench.queued(proc, [series], objects) for _ in range(2)]
    claimed = await bench.queued(proc, [series], objects)
    lease = await proc.claim()
    assert lease is not None
    done = await bench.queued(proc, [series], objects)
    assert (await bench.admin.post(f"{bench.url}/jobs/{done}:cancel")).status_code == 200
    open_jobs = {*queued, claimed}

    revoked = await bench.admin.delete(f"{bench.url}/processors/{proc.id}/token")
    assert revoked.status_code == 204
    events = (await bench.admin.get(f"{bench.url}/audit", params={"limit": 1000})).json()
    (revoke,) = [e for e in events if e["action"] == "processor.revoke"]
    cancels = [e for e in events if e["action"] == "job.cancel"]
    by_revoke = [e for e in cancels if e["objectId"] in open_jobs]
    assert {e["objectId"] for e in by_revoke} == open_jobs and len(by_revoke) == len(open_jobs)
    assert {e["actorId"] for e in by_revoke} == {revoke["actorId"]}
    assert [e["objectId"] for e in cancels].count(done) == 1
    for job_id in open_jobs:
        job = (await bench.admin.get(f"{bench.url}/jobs/{job_id}")).json()
        assert job["status"] == "cancelled"

    # A removal of a revoked processor cancels nothing more.
    record = bench.ring.sign("removal", subjectId=proc.id)
    removed = await bench.admin.post(f"{bench.url}/removals", json={"record": record})
    assert removed.status_code == 200, removed.text
    assert (await bench.actions()).count("job.cancel") == len(cancels)


async def test_the_job_statement_must_name_the_job(bench: Bench, sign_in: SignIn) -> None:
    """YGG1 1.3 §6.3 (review finding R1-M3): the server queues a job only with the caller's
    statement, signed as a member of the log, naming exactly this job. Defence in depth: the
    processor verifies it against its own replay, and refuses a job without one."""
    proc = await bench.register()
    series, assets = await bench.series_with_assets()
    body = bench.job(proc, [series], [series, *assets])
    without_parameters = {k: v for k, v in body.items() if k != "parameters"}
    for changed in (
        body | {"id": str(uuid.uuid7())},
        body
        | {"grants": [*body["grants"][:-1], {**body["grants"][-1], "key": b64(os.urandom(80))}]},
        without_parameters,
    ):
        response = await bench.create(changed)
        assert (response.status_code, problem_type(response)) == (422, "invalid-statement"), changed
    other = await member(bench.lab.data, sign_in, flags={"canRunProcessors": True})
    theirs = bench.signed(body, other)
    response = await bench.create(theirs)
    assert (response.status_code, problem_type(response)) == (422, "invalid-statement")
    unsigned = {k: v for k, v in body.items() if k != "statement"}
    response = await bench.admin.post(f"{bench.url}/jobs", json=unsigned)
    assert response.status_code == 422, response.text
    created = await bench.create(body)
    assert created.status_code == 201, created.text
    lease = await proc.claim()
    assert lease is not None and lease["statement"] == body["statement"]


# --- Claims: processors collect their registrations' tokens (specs/ygg1 §6.6) ------------------


async def test_last_seen(bench: Bench) -> None:
    """Members see when a processor last reached the server: null before, set by a request with
    its token, written at most once a minute, and set by a signed claim."""
    keys = Identity()
    proc = await bench.register(keys=keys)

    async def seen() -> str | None:
        row = (await bench.admin.get(f"{bench.url}/processors/{proc.id}")).json()
        value: str | None = row["lastSeenAt"]
        return value

    assert await seen() is None
    assert await proc.claim() is None
    first = await seen()
    assert first is not None
    assert await proc.claim() is None
    assert await seen() == first  # within a minute: no second write

    async with bench.sessionmaker() as db:
        await db.execute(
            update(Processor).where(Processor.id == uuid.UUID(proc.id)).values(last_seen_at=None)
        )
        await db.commit()
    response = await proc.http.post("/v1/processors/claims", json=signed_claim(keys))
    assert response.status_code == 200, response.text
    assert await seen() is not None


def signed_claim(
    keys: Identity, *, origin: str = WEB_ORIGIN, at: int | None = None
) -> dict[str, str]:
    claim = ProcessorClaim(
        origin, keys.x25519, keys.ed25519, at if at is not None else time.time_ns() // 1_000_000
    )
    encoded, signature = sign_processor_claim(bytes(keys.signing), claim)
    return {"claim": b64(encoded), "signature": b64(signature)}


async def test_claims_hand_out_tokens(bench: Bench) -> None:
    keys = Identity()
    first = await bench.register(keys=keys)
    second = await bench.register(keys=keys)
    other = await bench.register()
    http = first.http
    url = "/v1/processors/claims"

    request = signed_claim(keys)
    valid("claim-registrations-request", request)
    response = await http.post(url, json=request)
    assert response.status_code == 200, response.text
    body = response.json()
    valid("claim-registrations-response", body)
    assert [r["processor"] for r in body["registrations"]] == sorted([first.id, second.id])
    assert sorted(body["active"]) == sorted([first.id, second.id])
    assert {r["project"] for r in body["registrations"]} == {bench.url.rsplit("/", 1)[1]}
    tokens = {r["processor"]: r["token"] for r in body["registrations"]}
    # The claimed tokens work; the ones registration returned stopped.
    assert (await first.get("/context", token=tokens[first.id])).status_code == 200
    stale = await first.get("/context")
    assert (stale.status_code, problem_type(stale)) == (401, "invalid-token")
    assert (await other.get("/context")).status_code == 200

    # Known registrations keep their tokens; a revoked one leaves `active`.
    await bench.admin.delete(f"{bench.url}/processors/{second.id}/token")
    again = await http.post(url, json={**signed_claim(keys), "known": [first.id]})
    assert again.status_code == 200, again.text
    assert again.json() == {"registrations": [], "active": [first.id]}
    assert (await first.get("/context", token=tokens[first.id])).status_code == 200
    assert "processor.claim" in await bench.actions()


async def test_claims_are_checked(bench: Bench) -> None:
    keys = Identity()
    proc = await bench.register(keys=keys)
    http, url = proc.http, "/v1/processors/claims"
    now = time.time_ns() // 1_000_000

    async def refused(body: dict[str, Any]) -> None:
        response = await http.post(url, json=body)
        assert (response.status_code, problem_type(response)) == (401, "invalid-claim"), body

    accepted = signed_claim(keys, at=now)
    await refused({**accepted, "signature": signed_claim(Identity(), at=now)["signature"]})
    await refused(signed_claim(keys, origin="https://other.example.org", at=now))
    await refused(signed_claim(keys, at=now - 10 * 60 * 1000))
    await refused(signed_claim(keys, at=now + 10 * 60 * 1000))
    assert (await http.post(url, json=accepted)).status_code == 200
    # The same claim, or an earlier one, is not accepted twice.
    await refused(accepted)
    await refused(signed_claim(keys, at=now - 1))
    # Keys nobody registered get nothing, and leave nothing behind (audit SEC-09).
    nobody = Identity()
    stranger = await http.post(url, json=signed_claim(nobody))
    assert stranger.json() == {"registrations": [], "active": []}
    async with bench.sessionmaker() as db:
        stored = await db.get(ProcessorClaimTime, bytes(nobody.ed25519))
        assert stored is None


async def test_a_catalog_entry_a_project_uses_is_withdrawn_before_it_is_deleted(
    bench: Bench, superadmin: httpx2.AsyncClient
) -> None:
    await bench.register()
    admin = "/v1/admin/processor-catalog"
    descriptor = json.dumps(THRESHOLD).encode()
    added = await superadmin.post(admin, json={"descriptorBytes": b64(descriptor)})
    assert added.status_code == 201, added.text
    entry = added.json()
    assert entry["usedBy"] == 1
    url = f"{admin}/{entry['id']}"
    offered = await superadmin.delete(url)
    assert (offered.status_code, problem_type(offered)) == (409, "catalog-offered")
    assert (await superadmin.post(f"{url}/withdraw")).status_code == 200
    assert (await superadmin.delete(url)).status_code == 204
