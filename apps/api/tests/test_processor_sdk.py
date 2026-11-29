"""The processor SDK against the real API, storage and database.

A member's client writes an encrypted NIfTI series as the web app does, registers the SDK's
threshold processor (`sdk/python-processor/examples/threshold`) with keys from `ygg-processor
keygen`'s code, and creates a job with grants and parameters. The SDK's `Runner` then claims it
over HTTP (in process), and the member reads back a proposal whose labelmap decrypts to a NIfTI on
the input's geometry. Other tests drive the runner through cancellation, failure, an epoch
rotation mid-job and the trust checks.
"""

import asyncio
import base64
import gzip
import hashlib
import importlib
import json
import sys
import threading
import uuid
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

import httpx2
import nibabel
import numpy as np
import pytest
from asgi_ws import Socket, member_headers
from conftest import WEB_ORIGIN, ClientFactory
from fastapi import FastAPI
from signing import b64, job_statement
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import LABEL, TASKS, Lab, lab, manifest_text  # noqa: F401
from test_data import data  # noqa: F401
from test_manifests import REPOSITORY, publication
from test_processors import superadmin_of, valid

from ygg_api.auth.sessions import get_app_settings
from ygg_api.settings import Settings
from yggdrasil_processor import Job, Message, Runner, read_labelmap
from yggdrasil_processor.claiming import Claimer, Registration
from yggdrasil_processor.client import ApiError
from yggdrasil_processor.crypto import (
    HEADER_BYTES,
    BoundContext,
    EpochKey,
    Output,
    Ygg1Error,
    decrypt_asset,
    derive_object_key,
    encrypt_asset,
    epoch_secret,
    open_bound_object,
    open_key,
    open_session_message,
    parameters_hash,
    record_hash,
    seal_bound_object,
    seal_key,
    seal_session_message,
    session_key,
    verify_output_signature,
)
from yggdrasil_processor.keys import ProcessorKeys
from yggdrasil_processor.labelmap import Geometry
from yggdrasil_processor.session import decode_mask
from yggdrasil_processor.trust import TrustError

nib: Any = nibabel
"""nibabel, whose calls are partly untyped."""

EXAMPLE = REPOSITORY / "sdk/python-processor/examples/threshold"
sys.path.insert(0, str(EXAMPLE))
threshold: Any = importlib.import_module("threshold")
PROJECTION_EXAMPLE = REPOSITORY / "sdk/python-processor/examples/projection"
sys.path.insert(0, str(PROJECTION_EXAMPLE))
projection: Any = importlib.import_module("projection")
PROJECTION = (PROJECTION_EXAMPLE / "descriptor.json").read_bytes()

DESCRIPTOR = (EXAMPLE / "descriptor.json").read_bytes()
FOREGROUND = {"id": "foreground", "name": "Foreground", "color": "#30A46C"}
VERSION = 3
PROCESSORS = [
    {
        "id": "threshold",
        "trigger": "manual",
        "access": "per-job",
        "outputs": [{"output": "mask", "task": "mask"}],
    }
]


def sdk_manifest() -> str:
    """The lab's tasks, with the mask task also defining the threshold's `foreground` label."""
    tasks = [
        {**task, "config": {"labels": [LABEL, FOREGROUND]}} if task["id"] == "mask" else task
        for task in TASKS
    ]
    document = json.loads(manifest_text(VERSION, tasks))
    document["processors"] = PROCESSORS
    return json.dumps(document)


def phantom() -> tuple[np.ndarray[Any, Any], np.ndarray[Any, Any]]:
    """An oblique, left-handed CT-like volume: air at -1000 HU with a 1000 HU block and a
    gradient; and its voxel-to-RAS affine."""
    k = np.meshgrid(np.arange(20), np.arange(16), np.arange(12), indexing="ij")[2]
    volume = (-1000 + 40 * k).astype(np.int16)
    volume[6:14, 4:10, 3:8] = 1000
    angle = np.deg2rad(25)
    rotation = np.array(
        [[np.cos(angle), -np.sin(angle), 0], [np.sin(angle), np.cos(angle), 0], [0, 0, 1]]
    )
    linear = rotation @ np.diag([0.8, 0.9, -2.5])
    affine = np.eye(4)
    affine[:3, :3] = linear
    affine[:3, 3] = [-30.0, 12.5, 40.0]
    return volume, affine


def geometry_of(shape: tuple[int, ...], affine: np.ndarray[Any, Any]) -> dict[str, Any]:
    """specs/geometry/volume-v1.md §4.3, computed here independently of the SDK."""
    flip = np.array([-1.0, -1.0, 1.0])
    spacing = [float(np.linalg.norm(affine[:3, a])) for a in range(3)]
    return {
        "dimensions": [int(n) for n in shape],
        "spacing": spacing,
        "origin": [float(v) for v in flip * affine[:3, 3]],
        "direction": [[float(v) for v in flip * affine[:3, a] / spacing[a]] for a in range(3)],
    }


@dataclass
class Member:
    """A member's client: writes encrypted rows and assets under epoch 1, and reads results."""

    lab: Lab
    epoch_key: EpochKey
    signers: dict[str, bytes] = field(default_factory=dict)
    """The Ed25519 key of each processor it registered, by registration ID."""
    project_root: bytes = b""
    parameters_keys: dict[str, bytes] = field(default_factory=dict)
    """The key of each job's parameters, by their ID."""
    statements: dict[str, bytes] = field(default_factory=dict)
    """The hash of each job's statement this client signed (YGG1 1.3), by job ID."""
    plaintexts: dict[str, bytes] = field(default_factory=dict)
    """The plaintext of each asset it uploaded, by ID."""

    @property
    def url(self) -> str:
        return self.lab.url

    @property
    def http(self) -> httpx2.AsyncClient:
        return self.lab.admin

    async def root(self) -> bytes:
        """The project's root, which the registration dialog shows: the genesis record's hash."""
        entries = (await self.http.get(f"{self.url}/log")).json()
        return record_hash(base64.b64decode(entries[0]["record"]))

    def key(self, object_id: str) -> bytes:
        return derive_object_key(
            epoch_secret(self.lab.data.ring.setup.id, self.epoch_key), object_id
        )

    def meta(
        self, object_id: str, document: dict[str, Any], parent: str | None = None
    ) -> dict[str, Any]:
        """Row metadata as members write it (YGG1 1.1): bound to the kind and parent."""
        context = BoundContext.entity_meta(
            str(self.lab.data.ring.setup.id), document["kind"], parent
        )
        sealed = seal_bound_object(
            self.key(object_id), json.dumps(document).encode(), context, object_id=object_id
        )
        return {"enc": b64(sealed), "epoch": 1, "revision": 0}

    async def post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        response = await self.http.post(f"{self.url}{path}", json=body)
        assert response.status_code == 201, response.text
        result: dict[str, Any] = response.json()
        return result

    async def nifti_series(
        self, volume: np.ndarray[Any, Any], affine: np.ndarray[Any, Any]
    ) -> tuple[str, str]:
        """A patient, study and CT series holding one gzipped NIfTI asset; returns the series'
        and the asset's IDs."""
        patient, study, series, asset = (str(uuid.uuid7()) for _ in range(4))
        await self.post(
            "/patients",
            {
                "id": patient,
                "siteId": self.lab.data.sites[0],
                "encMeta": self.meta(patient, {"kind": "patient", "pseudonym": "SDK-001"}),
            },
        )
        await self.post(
            "/studies",
            {
                "id": study,
                "patientId": patient,
                "ordinal": 0,
                "encMeta": self.meta(study, {"kind": "study", "label": "baseline"}, patient),
            },
        )
        image = nib.Nifti1Image(volume, affine)
        image.set_sform(affine, code=1)
        image.set_qform(affine, code=1)
        await self.post(
            "/series",
            {
                "id": series,
                "studyId": study,
                "modality": "ct",
                "plugin": "ygg.volume@1",
                "encMeta": self.meta(
                    series,
                    {"kind": "series", "geometry": geometry_of(volume.shape, affine)},
                    study,
                ),
            },
        )
        plaintext = gzip.compress(image.to_bytes())
        self.plaintexts[asset] = plaintext
        container = b"".join(
            encrypt_asset(
                self.key(asset),
                asset,
                epoch=1,
                key_mode="derived",
                plaintext_length=len(plaintext),
                source=[plaintext],
            )
        )
        meta = {"kind": "asset", "format": "nifti", "mediaType": "application/gzip"}
        slots = await self.post(
            "/assets",
            {
                "assets": [
                    {
                        "id": asset,
                        "seriesId": series,
                        "size": len(container),
                        "sha256": b64(hashlib.sha256(container).digest()),
                        "encMeta": self.meta(asset, meta, series),
                    }
                ]
            },
        )
        async with httpx2.AsyncClient() as storage:
            upload = slots["slots"][0]["upload"]
            put = await storage.put(upload["url"], content=container, headers=upload["headers"])
            assert put.status_code == 200, put.text
        done = await self.http.post(f"{self.url}/assets/{asset}/complete")
        assert done.status_code == 200, done.text
        return series, asset

    async def register(
        self, keys: ProcessorKeys, descriptor: bytes = DESCRIPTOR, entry: str = "threshold"
    ) -> tuple[str, str]:
        """Signs and posts the threshold processor's registration (or another ``entry``'s);
        returns its ID and token."""
        processor_id = str(uuid.uuid7())
        ring = self.lab.data.ring
        body = {
            "processor": entry,
            "descriptor": json.loads(descriptor),
            "publicKeys": keys.public_keys(),
            "access": "per-job",
            "signed": ring.sign(
                "processor",
                processorId=processor_id,
                descriptorSha256=hashlib.sha256(descriptor).digest(),
                x25519=keys.x25519,
                ed25519=keys.ed25519,
                access="per-job",
                entryId=entry,
            ),
        }
        valid("registration-request", body)
        response = await self.http.post(f"{self.url}/processors", json=body)
        assert response.status_code == 201, response.text
        self.signers[processor_id] = keys.ed25519
        self.project_root = await self.root()
        return processor_id, str(response.json()["token"])

    async def job(
        self,
        keys: ProcessorKeys,
        processor_id: str,
        series: str,
        inputs: list[str],
        parameters: bytes,
        *,
        session: bool = False,
        granted: dict[str, bytes] | None = None,
    ) -> str:
        """A manual run on ``series`` (or an interactive ``session``): each input's key re-sealed
        to the processor, bound to the project's root (YGG1 1.1)."""
        root = await self.root()
        grants = [
            {
                "object": object_id,
                "epoch": 1,
                "key": b64(
                    seal_key(
                        keys.x25519,
                        (granted or {}).get(object_id) or self.key(object_id),
                        purpose="bound-object-key-grant",
                        subject_id=object_id,
                        epoch=1,
                        root=root,
                    )
                ),
            }
            for object_id in inputs
        ]
        epoch = self.lab.data.ring.epoch
        # The job's ID, chosen here: the parameters are bound to it (YGG1 1.2 §4.2).
        job_id = str(uuid.uuid7())
        # Derived like every member-written key (YGG1 §4.2), so members can check the hash.
        parameters_id = str(uuid.uuid7())
        parameters_key = self.key(parameters_id)
        self.parameters_keys[parameters_id] = parameters_key
        body: dict[str, Any] = {
            "id": job_id,
            "processor": processor_id,
            "targets": [{"kind": "series", "id": series}],
            "grants": grants,
            "parameters": {
                "id": parameters_id,
                "epoch": epoch,
                "key": b64(
                    seal_key(
                        keys.x25519,
                        parameters_key,
                        purpose="bound-object-key-grant",
                        subject_id=parameters_id,
                        epoch=epoch,
                        root=root,
                    )
                ),
                "ciphertext": b64(
                    seal_bound_object(
                        parameters_key,
                        parameters,
                        BoundContext.job_parameters(str(self.lab.data.ring.setup.id), job_id),
                        object_id=parameters_id,
                    )
                ),
            },
        }
        if session:
            body["session"] = True
        setup = self.lab.data.ring.setup
        statement = job_statement(setup.identity, setup.admin_id, root, body)
        body["statement"] = statement
        self.statements[job_id] = hashlib.sha256(base64.b64decode(statement["statement"])).digest()
        valid("job-create-request", body)
        created = await self.post("/jobs", body)
        assert created["id"] == job_id
        return job_id

    async def job_detail(self, job_id: str) -> dict[str, Any]:
        response = await self.http.get(f"{self.url}/jobs/{job_id}")
        assert response.status_code == 200, response.text
        result: dict[str, Any] = response.json()
        return result

    def epoch_private(self, epoch: int) -> bytes:
        return bytes(self.lab.data.ring.epochs[epoch])

    def verify(self, output: Output, signature: str | None) -> None:
        """What a member's client checks before trusting a processor's output (YGG1 1.1 §6.2):
        a signature by one of the processors the log registered; version 2 (YGG1 1.3) when the
        output names its job's statement."""
        assert signature, f"{output.type} {output.object_id} is not signed"
        for processor_id, ed25519 in self.signers.items():
            try:
                verify_output_signature(
                    ed25519,
                    self.project_root,
                    replace(output, processor_id=processor_id),
                    base64.b64decode(signature),
                )
                return
            except Ygg1Error:
                continue
        raise AssertionError(f"{output.type} {output.object_id}: no registered processor signed it")

    def opened(
        self,
        object_id: str,
        sealed: dict[str, Any],
        context: BoundContext,
        revision: int = 0,
        statement: bytes | None = None,
    ) -> Any:
        """A processor-written small object (``SealedPayload`` or the API's stored shape), signed
        and bound to its job or its target and task, and (version 2) to ``statement``."""
        epoch = int(sealed["epoch"])
        sealed_key = base64.b64decode(sealed["sealedKey"])
        ciphertext = base64.b64decode(str(sealed.get("ciphertext", sealed.get("enc"))))
        self.verify(
            Output("", context.type, object_id, epoch, sealed_key, ciphertext, revision, statement),
            sealed.get("signature"),
        )
        key = open_key(
            self.epoch_private(epoch),
            sealed_key,
            purpose="object-key",
            subject_id=object_id,
            epoch=epoch,
        )
        return json.loads(
            open_bound_object(key, ciphertext, context, object_id=object_id, revision=revision)
        )

    def payload(self, annotation: dict[str, Any]) -> Any:
        """An annotation's payload, as the API lists it (a processor's, revision 1)."""
        target = annotation["target"]
        context = BoundContext.annotation_payload(
            str(self.lab.data.ring.setup.id), target["kind"], target["id"], annotation["task"]
        )
        # The row names the statement its job's processor signed under (YGG1 1.3 §6.2).
        stated = annotation["payload"].get("statementHash")
        statement = base64.b64decode(stated) if stated else None
        assert statement == self.statements.get(annotation["provenance"]["job"])
        return self.opened(annotation["id"], annotation["payload"], context, 1, statement)

    def log_entry(self, job_id: str, entry: dict[str, Any]) -> Any:
        """A log line or failure details (``{id, content}``) of job ``job_id``."""
        context = BoundContext.job_log(str(self.lab.data.ring.setup.id), job_id)
        return self.opened(entry["id"], entry["content"], context, 0, self.statements.get(job_id))

    async def log_messages(self, job_id: str) -> list[str]:
        page = (await self.http.get(f"{self.url}/jobs/{job_id}/logs")).json()
        return [self.log_entry(job_id, line)["message"] for line in page["items"]]

    async def read_asset(self, asset_id: str) -> bytes:
        row = (await self.http.get(f"{self.url}/assets/{asset_id}")).json()
        meta = row["encMeta"]
        epoch = int(meta["epoch"])
        key = open_key(
            self.epoch_private(epoch),
            base64.b64decode(meta["sealedKey"]),
            purpose="object-key",
            subject_id=asset_id,
            epoch=epoch,
        )
        downloads = await self.http.post(f"{self.url}/assets/downloads", json={"ids": [asset_id]})
        async with httpx2.AsyncClient() as storage:
            container = (await storage.get(downloads.json()["downloads"][0]["url"])).content
        sealed_key = base64.b64decode(meta["sealedKey"])
        statement = base64.b64decode(row["statementHash"]) if row.get("statementHash") else None
        assert statement is not None and statement in self.statements.values()
        output = Output(
            "", "asset", asset_id, epoch, sealed_key, container[:HEADER_BYTES], 0, statement
        )
        self.verify(output, row["signature"])
        return decrypt_asset(key, asset_id, container)


@dataclass
class Setup:
    member: Member
    make_client: ClientFactory
    stack: AsyncExitStack
    tmp: Path
    keys: ProcessorKeys
    processor_id: str
    token: str

    async def runner(
        self,
        function: Callable[[Job], Any] = threshold.process,
        *,
        descriptor: bytes = DESCRIPTOR,
        keys: ProcessorKeys | None = None,
        root: bytes | None = None,
        storage_transport: httpx2.AsyncBaseTransport | None = None,
        **options: Any,
    ) -> Runner:
        api = await self.stack.enter_async_context(self.make_client(origin=None))
        storage = await self.stack.enter_async_context(
            httpx2.AsyncClient(transport=storage_transport)
        )
        return Runner(
            function,
            processor_id=self.processor_id,
            token=self.token,
            keys=keys or self.keys,
            descriptor=descriptor,
            state_path=self.tmp / "trust.json",
            api=api,
            root=root or await self.member.root(),
            storage=storage,
            work_dir=self.tmp,
            wait=1,
            **options,
        )


@pytest.fixture
def quick_leases(app: FastAPI, settings: Settings) -> Iterator[Settings]:
    """Leases of 4 s, so heartbeats go out every second."""
    changed = settings.model_copy(update={"processor_lease_seconds": 4})
    app.dependency_overrides[get_app_settings] = lambda: changed
    yield changed
    app.dependency_overrides.pop(get_app_settings)


@pytest.fixture
async def setup(
    lab: Lab,  # noqa: F811
    make_client: ClientFactory,
    tmp_path: Path,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> AsyncIterator[Setup]:
    published = await lab.admin.post(
        f"{lab.url}/manifests", json=publication(lab.data.ring.setup, sdk_manifest())
    )
    assert published.status_code == 201, published.text
    # Registering a processor the catalog does not offer is a superadmin's (owner decision of
    # 29 November 2026): the lab's admin connects it, as an operator would.
    await superadmin_of(sessionmaker, lab.admin)
    private = lab.data.ring.epochs[1]
    member = Member(lab, EpochKey(1, bytes(private.public_key), bytes(private)))
    keys = ProcessorKeys.generate()
    processor_id, token = await member.register(keys)
    async with AsyncExitStack() as stack:
        yield Setup(member, make_client, stack, tmp_path, keys, processor_id, token)


# --- Claimed registrations (specs/ygg1 §6.6) --------------------------------------------------


async def test_a_claimed_registration_runs_its_jobs(setup: Setup) -> None:
    """A processor holding only its keys collects its registration with a claim, runs its job,
    pins the project's log, and stops when the registration is revoked."""
    member = setup.member
    volume, affine = phantom()
    series, asset = await member.nifti_series(volume, affine)
    job_id = await member.job(
        setup.keys, setup.processor_id, series, [series, asset], b'{"threshold":300}'
    )
    api = await setup.stack.enter_async_context(setup.make_client(origin=None))
    storage = await setup.stack.enter_async_context(httpx2.AsyncClient())
    state = setup.tmp / "state"
    state.mkdir()

    def make_runner(registration: Registration, path: Path) -> Runner:
        return Runner(
            threshold.process,
            processor_id=registration.processor,
            token=registration.token,
            keys=setup.keys,
            descriptor=DESCRIPTOR,
            state_path=path,
            api=api,
            tofu=True,
            storage=storage,
            work_dir=setup.tmp,
            wait=1,
        )

    claimer = Claimer(
        api=api, url=WEB_ORIGIN, keys=setup.keys, state=state, make_runner=make_runner, interval=0.2
    )
    task = asyncio.ensure_future(claimer.run())
    try:
        for _ in range(150):
            detail = await member.job_detail(job_id)
            if detail["status"] in ("succeeded", "failed"):
                break
            await asyncio.sleep(0.2)
    finally:
        claimer.stop()
        await task
    assert detail["status"] == "succeeded", detail

    held = json.loads((state / "registrations.json").read_text())
    assert list(held) == [setup.processor_id]
    assert (state / "registrations.json").stat().st_mode & 0o077 == 0
    pin = json.loads((state / f"{setup.processor_id}.trust.json").read_text())
    assert pin["project"] == str(member.lab.data.ring.setup.id)
    # The claim rotated the token the registration returned.
    stale = await api.get(
        f"/v1/processors/{setup.processor_id}/context",
        headers={"Authorization": f"Bearer {setup.token}"},
    )
    assert stale.status_code == 401
    # A restarted process keeps the token it holds; a revoked registration is dropped.
    again = Claimer(api=api, url=WEB_ORIGIN, keys=setup.keys, state=state, make_runner=make_runner)
    assert await again.collect() == {
        setup.processor_id: Registration(
            setup.processor_id,
            held[setup.processor_id]["project"],
            held[setup.processor_id]["token"],
        )
    }
    revoked = await member.lab.admin.delete(f"{member.url}/processors/{setup.processor_id}/token")
    assert revoked.status_code == 204
    assert await again.collect() == {}
    assert json.loads((state / "registrations.json").read_text()) == {}


# --- End to end -------------------------------------------------------------------------------


async def test_threshold_processor_end_to_end(setup: Setup) -> None:
    """Seeded series + registered threshold processor → job → a proposal labelmap that decrypts
    to a NIfTI on the input's geometry, with every other voxel left alone."""
    member = setup.member
    volume, affine = phantom()
    series, asset = await member.nifti_series(volume, affine)
    job_id = await member.job(
        setup.keys, setup.processor_id, series, [series, asset], b'{"threshold":300}'
    )

    runner = await setup.runner()
    await runner.run(max_jobs=1)

    detail = await member.job_detail(job_id)
    assert detail["status"] == "succeeded", detail
    # Outputs in the order written: the mask asset, then the annotation referencing it.
    mask_id, annotation_id = detail["outputs"]
    annotation = (await member.http.get(f"{member.url}/annotations/{annotation_id}")).json()
    assert (annotation["status"], annotation["task"], annotation["type"]) == (
        "proposal",
        f"mask@{VERSION}",
        "ygg.segmentation.labelmap@1",
    )
    assert annotation["target"] == {"kind": "series", "id": series}
    assert annotation["provenance"] == {
        "actor": {"kind": "processor", "id": "threshold", "version": "1.0.0"},
        "job": job_id,
        "method": "automatic",
        # An HMAC under the parameters' key, never the plain SHA-256 (review finding L20).
        "parametersHash": parameters_hash(
            next(iter(member.parameters_keys.values())), b'{"threshold":300}'
        ),
    }
    assert detail["statedParametersHashes"] == [annotation["provenance"]["parametersHash"]]
    assert hashlib.sha256(b'{"threshold":300}').hexdigest() not in detail["statedParametersHashes"]
    payload = member.payload(annotation)
    assert payload == {
        "body": {
            "mask": {"asset": mask_id, "encoding": "nifti+gzip"},
            # Counted from the mask written (contracts 1.44.0): the block above 300 HU.
            "segments": [{"value": 1, "label": "foreground", "voxels": 8 * 6 * 5}],
        },
        "selector": {"space": "voxel", "frameOfReference": "series"},
    }
    assert annotation["assets"] == [mask_id]

    # The mask is a NIfTI-1 labelmap on the input's geometry (volume-v1 §6), read by nibabel.
    plaintext = await member.read_asset(mask_id)
    mask = nib.Nifti1Image.from_bytes(gzip.decompress(plaintext))
    header = mask.header
    assert mask.shape == volume.shape
    assert header.get_data_dtype() == np.uint8
    assert int(header["sform_code"]) == int(header["qform_code"]) == 1
    assert np.allclose(mask.get_sform(), affine, atol=1e-4)
    assert np.allclose(mask.get_qform(), affine, atol=1e-4)
    assert header.get_xyzt_units()[0] == "mm"
    assert bytes(header["descrip"]).strip(b"\0") == b""
    expected = (volume > 300).astype(np.uint8)
    assert np.array_equal(np.asarray(mask.dataobj), expected)
    assert int(expected.sum()) == 8 * 6 * 5
    # The SDK's own §6 reader agrees, against the series' geometry.
    target = Geometry.from_json(geometry_of(volume.shape, affine))
    read = read_labelmap(plaintext, target)
    assert read.values() == {1}

    # Log lines reached the members, sealed to the epoch.
    messages = await member.log_messages(job_id)
    assert "series 1 of 1: 240 voxels above 300" in messages
    assert messages[-1] == "uploading 1 assets and 1 results"
    # The processor pinned the project's log.
    pin = json.loads((setup.tmp / "trust.json").read_text())
    assert pin["project"] == str(member.lab.data.ring.setup.id)

    # Running it again on the same series supersedes the first proposal.
    job_again = await member.job(
        setup.keys, setup.processor_id, series, [series, asset], b'{"threshold":-1000}'
    )
    await (await setup.runner()).run(max_jobs=1)
    again = await member.job_detail(job_again)
    assert again["status"] == "succeeded"
    gone = await member.http.get(f"{member.url}/annotations/{annotation_id}")
    assert gone.status_code == 404
    listed = (
        await member.http.get(f"{member.url}/annotations", params={"seriesId": series})
    ).json()["items"]
    (latest,) = [a for a in listed if a["task"] == f"mask@{VERSION}"]
    body = member.payload(latest)
    second = read_labelmap(await member.read_asset(body["body"]["mask"]["asset"]), target)
    assert second.voxels.count(1) == int((volume > -1000).sum())


async def test_a_cancelled_job_stops_and_writes_nothing(
    setup: Setup, quick_leases: Settings
) -> None:
    member = setup.member
    volume, affine = phantom()
    series, asset = await member.nifti_series(volume, affine)
    job_id = await member.job(setup.keys, setup.processor_id, series, [series, asset], b"{}")
    started, seen = threading.Event(), threading.Event()

    def slow(job: Job) -> None:
        assert job.parameters == {"threshold": 300}
        started.set()
        for _ in range(200):
            if job.cancelled:
                seen.set()
                return
            threading.Event().wait(0.05)
        threshold.process(job)

    runner = await setup.runner(slow)
    running = asyncio.ensure_future(runner.run(max_jobs=1))
    assert await asyncio.to_thread(started.wait, 20)
    cancelled = await member.http.post(f"{member.url}/jobs/{job_id}:cancel")
    assert cancelled.status_code == 200, cancelled.text
    await asyncio.wait_for(running, 20)
    assert seen.is_set()
    detail = await member.job_detail(job_id)
    assert (detail["status"], detail["outputs"]) == ("cancelled", [])


async def test_a_failing_function_fails_the_job_with_sealed_details(setup: Setup) -> None:
    member = setup.member
    volume, affine = phantom()
    series, asset = await member.nifti_series(volume, affine)
    job_id = await member.job(setup.keys, setup.processor_id, series, [series, asset], b"{}")

    def broken(job: Job) -> None:
        job.log("about to fail", "warning")
        raise RuntimeError("the model ran out of memory")

    await (await setup.runner(broken)).run(max_jobs=1)
    detail = await member.job_detail(job_id)
    assert detail["status"] == "failed"
    error = detail["error"]
    entry = member.log_entry(job_id, error)
    assert entry == {"level": "error", "message": "RuntimeError: the model ran out of memory"}
    assert "about to fail" in await member.log_messages(job_id)


async def test_invalid_parameters_fail_the_job(setup: Setup) -> None:
    member = setup.member
    volume, affine = phantom()
    series, asset = await member.nifti_series(volume, affine)
    job_id = await member.job(
        setup.keys, setup.processor_id, series, [series, asset], b'{"threshold":"high"}'
    )
    await (await setup.runner()).run(max_jobs=1)
    detail = await member.job_detail(job_id)
    assert detail["status"] == "failed"
    message = member.log_entry(job_id, detail["error"])["message"]
    assert message.startswith("ValidationError: 'high' is not of type 'number'")


async def test_an_epoch_rotation_mid_job_is_followed(setup: Setup) -> None:
    """The epoch changes while the function runs: the upload is refused (`epoch-mismatch`), the
    runner reloads and verifies the context, and seals everything to the new epoch."""
    member = setup.member
    volume, affine = phantom()
    series, asset = await member.nifti_series(volume, affine)
    job_id = await member.job(setup.keys, setup.processor_id, series, [series, asset], b"{}")

    async def rotating(job: Job) -> None:
        await member.lab.data.ring.rotate()
        await asyncio.to_thread(threshold.process, job)

    await (await setup.runner(rotating)).run(max_jobs=1)
    detail = await member.job_detail(job_id)
    assert detail["status"] == "succeeded", detail
    listed = (
        await member.http.get(f"{member.url}/annotations", params={"seriesId": series})
    ).json()["items"]
    (result,) = [a for a in listed if a["task"] == f"mask@{VERSION}"]
    assert result["payload"]["epoch"] == 2
    body = member.payload(result)
    row = (await member.http.get(f"{member.url}/assets/{body['body']['mask']['asset']}")).json()
    assert row["encMeta"]["epoch"] == 2


async def test_the_runner_refuses_what_does_not_verify(setup: Setup) -> None:
    member = setup.member
    # Another descriptor than the registered one (its bytes differ).
    changed = json.dumps({**json.loads(DESCRIPTOR), "name": "Something else"}).encode()
    with pytest.raises(TrustError, match="another descriptor"):
        await (await setup.runner(descriptor=changed)).refresh()
    # Other keys than the registered ones.
    with pytest.raises(TrustError, match="other public keys"):
        await (await setup.runner(keys=ProcessorKeys.generate())).refresh()
    # Anchored on another root (H2): refused, and nothing is pinned.
    with pytest.raises(TrustError, match="not the configured root"):
        await (await setup.runner(root=bytes(32))).refresh()
    assert not (setup.tmp / "trust.json").exists()
    # A good start pins the log; a pin of another root is refused afterwards.
    await (await setup.runner()).refresh()
    pin = json.loads((setup.tmp / "trust.json").read_text())
    pin["root"] = "00" * 32
    (setup.tmp / "trust.json").write_text(json.dumps(pin))
    with pytest.raises(TrustError, match="pins root"):
        await (await setup.runner()).refresh()
    # A pin further than the log reaches: the log was rolled back.
    (setup.tmp / "trust.json").unlink()
    await (await setup.runner()).refresh()
    pin = json.loads((setup.tmp / "trust.json").read_text())
    pin["head"]["seq"] += 5
    (setup.tmp / "trust.json").write_text(json.dumps(pin))
    with pytest.raises(TrustError, match="rolled back"):
        await (await setup.runner()).refresh()
    # A pinned head the log no longer passes through: it was rewritten.
    (setup.tmp / "trust.json").unlink()
    await (await setup.runner()).refresh()
    pin = json.loads((setup.tmp / "trust.json").read_text())
    pin["head"]["hash"] = "11" * 32
    (setup.tmp / "trust.json").write_text(json.dumps(pin))
    with pytest.raises(TrustError, match="rewritten"):
        await (await setup.runner()).refresh()
    # A removed processor stops at once.
    (setup.tmp / "trust.json").unlink()
    ring = member.lab.data.ring
    removal = await member.http.post(
        f"{member.url}/removals",
        json={"record": ring.sign("removal", subjectId=setup.processor_id)},
    )
    assert removal.status_code in (200, 201), removal.text
    with pytest.raises(ApiError, match="invalid-token"):
        await (await setup.runner()).refresh()


# --- Robustness -----------------------------------------------------------------------


def noisy_phantom() -> tuple[np.ndarray[Any, Any], np.ndarray[Any, Any]]:
    """The phantom's geometry over a volume of noise, so its gzipped NIfTI spans several YGG1
    chunks (64 KiB each)."""
    _, affine = phantom()
    rng = np.random.default_rng(64)
    return rng.integers(-1000, 1000, size=(80, 64, 40), dtype=np.int16), affine


class _Cut(httpx2.AsyncByteStream):
    """A response body whose connection drops after ``at`` bytes."""

    def __init__(self, inner: Any, at: int) -> None:
        self.inner = inner
        self.at = at

    async def __aiter__(self) -> AsyncIterator[bytes]:
        sent = 0
        async for block in self.inner:
            if sent + len(block) >= self.at:
                yield block[: self.at - sent]
                await self.inner.aclose()
                raise httpx2.ReadError("connection reset by peer")
            sent += len(block)
            yield block

    async def aclose(self) -> None:
        await self.inner.aclose()


class CuttingTransport(httpx2.AsyncBaseTransport):
    """Real HTTP to storage, with the first GETs' bodies cut where ``cuts`` says."""

    def __init__(self, cuts: list[int]) -> None:
        self.inner = httpx2.AsyncHTTPTransport()
        self.cuts = list(cuts)
        self.gets: list[tuple[str | None, int]] = []
        """The Range header and the status of each GET."""

    async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
        response = await self.inner.handle_async_request(request)
        if request.method == "GET":
            self.gets.append((request.headers.get("Range"), response.status_code))
            if self.cuts:
                response.stream = _Cut(response.stream, self.cuts.pop(0))
        return response

    async def aclose(self) -> None:
        await self.inner.aclose()


async def test_an_invalid_payload_fails_the_job_before_posting(setup: Setup) -> None:
    """The server cannot read payloads: the SDK checks each against its type's body schema and
    fails the job with the problem before any upload or result."""
    member = setup.member
    volume, affine = phantom()
    series, asset = await member.nifti_series(volume, affine)
    job_id = await member.job(setup.keys, setup.processor_id, series, [series, asset], b"{}")

    def mislabelled(job: Job) -> None:
        threshold.process(job)
        job.output_annotations[0].payload["body"]["segments"][0]["label"] = "Not a local ID"

    await (await setup.runner(mislabelled)).run(max_jobs=1)
    detail = await member.job_detail(job_id)
    assert (detail["status"], detail["outputs"]) == ("failed", [])
    message = member.log_entry(job_id, detail["error"])["message"]
    assert message.startswith("PayloadError: annotation ")
    assert "is not a valid ygg.segmentation.labelmap@1 body: body/segments/0/label:" in message
    assert "uploading" not in " ".join(await member.log_messages(job_id))


async def test_a_download_cut_mid_chunk_resumes(setup: Setup) -> None:
    """Storage drops the connection inside the second YGG1 chunk: the runner asks the real
    storage for the rest with a Range request, re-verifies every chunk and hands the function
    the same plaintext the member uploaded."""
    member = setup.member
    volume, affine = noisy_phantom()
    series, asset = await member.nifti_series(volume, affine)
    assert len(member.plaintexts[asset]) > 4 * 65536
    job_id = await member.job(
        setup.keys, setup.processor_id, series, [series, asset], b'{"threshold":0}'
    )
    seen: list[bytes] = []

    def reading(job: Job) -> None:
        seen.extend(a.read_bytes() for a in job.assets.values())
        threshold.process(job)

    transport = CuttingTransport([100_000, 150_000])
    await (await setup.runner(reading, storage_transport=transport)).run(max_jobs=1)
    detail = await member.job_detail(job_id)
    assert detail["status"] == "succeeded", detail
    assert seen == [member.plaintexts[asset]]
    assert transport.gets == [(None, 200), ("bytes=100000-", 206), ("bytes=250000-", 206)]
    mask_id = detail["outputs"][0]
    mask = read_labelmap(await member.read_asset(mask_id), None)
    assert mask.voxels.count(1) == int((volume > 0).sum())


async def test_two_jobs_run_at_once_in_one_process(setup: Setup, quick_leases: Settings) -> None:
    """One runner with ``jobs=2`` claims both jobs and runs them together (each function waits
    for the other); each lease (4 s here) stays alive through a function that runs longer."""
    member = setup.member
    volume, affine = phantom()
    first = await member.nifti_series(volume, affine)
    second = await member.nifti_series(volume, affine)
    jobs = [
        await member.job(setup.keys, setup.processor_id, s, [s, a], b'{"threshold":300}')
        for s, a in (first, second)
    ]
    barrier = threading.Barrier(2, timeout=20)
    targets: list[str] = []

    def together(job: Job) -> None:
        barrier.wait()
        targets.append(job.targets[0]["id"])
        threading.Event().wait(6)
        threshold.process(job)

    await (await setup.runner(together, jobs=2)).run(max_jobs=2)
    assert sorted(targets) == sorted([first[0], second[0]])
    for job_id in jobs:
        detail = await member.job_detail(job_id)
        assert detail["status"] == "succeeded", detail
        assert len(detail["outputs"]) == 2


# --- Interactive sessions -------------------------------------------------------------

GROW_EXAMPLE = REPOSITORY / "sdk/python-processor/examples/region-grow"
sys.path.insert(0, str(GROW_EXAMPLE))
region_grow: Any = importlib.import_module("region_grow")
GROW_DESCRIPTOR = (GROW_EXAMPLE / "descriptor.json").read_bytes()
REGION = {"id": "region", "name": "Region", "color": "#3E63DD"}


def test_region_grow_keeps_to_a_box_and_grows_from_its_centre() -> None:
    """A box alone seeds the region at its centre and keeps it inside the box, as smart
    segment's drag sends it."""
    volume = np.zeros((20, 20, 3), dtype=np.int16)
    volume[2:18, 2:18, 1] = 500
    session = type(
        "FakeSession",
        (),
        {
            "state": {"volume": volume},
            "job": type("FakeJob", (), {"parameters": {"tolerance": 10}}),
        },
    )()
    prompt = Message.of(
        "prompt", id=1, axis=2, slice=1, points=[], box={"min": [5, 6], "max": [9, 12]}
    )
    answer = region_grow.handle(session, prompt)
    assert answer is not None and answer.type == "mask"
    mask = np.frombuffer(bytes(decode_mask(answer.body, 20, 20)), dtype=np.uint8).reshape(20, 20).T
    expected = np.zeros((20, 20), dtype=np.uint8)
    expected[5:10, 6:13] = 1
    assert np.array_equal(mask, expected)


class _AsgiSocket:
    """The SDK's view of a session WebSocket (``send``, ``recv``) over the in-process app."""

    def __init__(self, socket: Socket) -> None:
        self.socket = socket

    async def send(self, message: bytes) -> None:
        await self.socket.send(message)

    async def recv(self) -> bytes | str:
        item = await self.socket.receive(60)
        if isinstance(item, bytes):
            return item
        if item.get("type") == "websocket.close":
            raise ConnectionError("closed")
        return json.dumps(item)


async def test_region_grow_session_end_to_end(app: FastAPI, setup: Setup) -> None:
    """A member opens a session of the region-grow example, clicks inside the phantom's block on
    one slice and gets back the block's outline on that slice, sealed both ways; leaving ends the
    session and the processor completes the job."""
    member = setup.member
    tasks = [
        {**task, "config": {"labels": [LABEL, FOREGROUND, REGION]}}
        if task["id"] == "mask"
        else task
        for task in TASKS
    ]
    document = json.loads(manifest_text(VERSION + 1, tasks))
    document["processors"] = [
        *PROCESSORS,
        {
            "id": "grow",
            "trigger": "interactive",
            "access": "per-job",
            "outputs": [{"output": "mask", "task": "mask"}],
        },
    ]
    published = await member.http.post(
        f"{member.url}/manifests",
        json=publication(member.lab.data.ring.setup, json.dumps(document)),
    )
    assert published.status_code == 201, published.text
    keys = ProcessorKeys.generate()
    processor_id, token = await member.register(keys, GROW_DESCRIPTOR, entry="grow")
    volume, affine = phantom()
    series, asset = await member.nifti_series(volume, affine)
    job_id = await member.job(keys, processor_id, series, [series, asset], b"{}", session=True)
    project = str(member.lab.data.ring.setup.id)
    (parameters_key,) = member.parameters_keys.values()
    key = session_key(parameters_key, job_id)

    @asynccontextmanager
    async def connect(url: str, headers: dict[str, str]) -> AsyncIterator[_AsgiSocket]:
        async with Socket(app, url.replace("ws://test", ""), headers) as socket:
            yield _AsgiSocket(socket)

    api = await setup.stack.enter_async_context(setup.make_client(origin=None))
    storage = await setup.stack.enter_async_context(httpx2.AsyncClient())
    runner = Runner(
        None,
        storage=storage,
        session_handler=region_grow.handle,
        connect=connect,
        processor_id=processor_id,
        token=token,
        keys=keys,
        descriptor=GROW_DESCRIPTOR,
        state_path=setup.tmp / "grow-trust.json",
        api=api,
        root=await member.root(),
        work_dir=setup.tmp,
        wait=1,
    )
    url = f"{member.url}/jobs/{job_id}/session"
    async with Socket(app, url, member_headers(member.http)) as client:
        assert await client.event() == {"event": "waiting"}
        serving = asyncio.ensure_future(runner.run(max_jobs=1))
        assert await client.event(60) == {"event": "connected"}

        def opened(sealed: bytes, seq: int) -> Message:
            return Message.decode(
                open_session_message(
                    key, sealed, project_id=project, job_id=job_id, sender="processor", seq=seq
                )
            )

        assert opened(await client.frame(60), 0).type == "ready"
        prompt = Message.of(
            "prompt", id=1, axis=2, slice=5, points=[{"x": 8, "y": 6, "positive": True}]
        )
        await client.send(
            seal_session_message(
                key, prompt.encode(), project_id=project, job_id=job_id, sender="member", seq=0
            )
        )
        answer = opened(await client.frame(60), 1)
        assert answer.header == {
            "type": "mask",
            "id": 1,
            "axis": 2,
            "slice": 5,
            "width": 20,
            "height": 16,
            "score": 1.0,
        }
        mask = np.frombuffer(bytes(decode_mask(answer.body, 20, 16)), dtype=np.uint8)
        expected = np.zeros((20, 16), dtype=np.uint8)
        expected[6:14, 4:10] = 1
        assert np.array_equal(mask.reshape(16, 20).T, expected)
        await client.close()
        await asyncio.wait_for(serving, 30)
    detail = await member.job_detail(job_id)
    assert (detail["status"], detail["session"], detail["outputs"]) == ("succeeded", True, [])


# --- Derived series (architecture §39) --------------------------------------------------------

READER = json.dumps(
    {
        **json.loads(DESCRIPTOR),
        "id": "org.example.pictures",
        "inputs": {"level": "series", "modalities": ["ygg.image2d@1"]},
    }
).encode()
"""A processor that reads pictures, as one chained to a derived series would."""


async def test_the_projection_example_writes_a_derived_series(setup: Setup) -> None:
    """The projection example on a CT: a new picture series next to it, signed, which a member
    opens and another processor reads under a grant, verifying every signature."""
    member = setup.member
    document = json.loads(sdk_manifest())
    document["manifestVersion"] = VERSION + 1
    document["processors"] = [
        *PROCESSORS,
        {
            "id": "projection",
            "trigger": "on-upload",
            "access": "per-job",
            "outputs": [{"output": "projection", "modality": "photo"}],
        },
        {"id": "reader", "trigger": "manual", "access": "per-job"},
    ]
    published = await member.http.post(
        f"{member.url}/manifests",
        json=publication(member.lab.data.ring.setup, json.dumps(document)),
    )
    assert published.status_code == 201, published.text
    keys = ProcessorKeys.generate()
    processor_id, token = await member.register(keys, PROJECTION, "projection")
    volume, affine = phantom()
    series, asset = await member.nifti_series(volume, affine)
    job_id = await member.job(keys, processor_id, series, [series, asset], b"{}")
    runner = await replace(setup, keys=keys, processor_id=processor_id, token=token).runner(
        projection.process, descriptor=PROJECTION
    )
    await runner.run(max_jobs=1)
    detail = await member.job_detail(job_id)
    assert detail["status"] == "succeeded", detail
    rows = (await member.http.get(f"{member.url}/series")).json()["items"]
    (derived,) = [row for row in rows if row.get("derivedFrom") == series]
    assert (derived["job"], derived["processor"]) == (job_id, processor_id)
    assert (derived["modality"], derived["plugin"], derived["assetCount"]) == (
        "photo",
        "ygg.image2d@1",
        1,
    )
    meta = derived["encMeta"]
    sealed_key = base64.b64decode(meta["sealedKey"])
    content = base64.b64decode(meta["enc"])
    member.verify(
        Output(
            "",
            "entity-meta",
            derived["id"],
            1,
            sealed_key,
            content,
            0,
            base64.b64decode(derived["statementHash"]),
        ),
        derived["signature"],
    )
    series_key = open_key(
        member.epoch_private(1),
        sealed_key,
        purpose="object-key",
        subject_id=derived["id"],
        epoch=1,
    )
    opened = json.loads(
        open_bound_object(
            series_key,
            content,
            BoundContext.entity_meta(
                str(member.lab.data.ring.setup.id), "series", derived["studyId"]
            ),
            object_id=derived["id"],
        )
    )
    assert opened["derivedFrom"] == {"series": series, "processor": processor_id, "job": job_id}
    assert opened["description"].startswith("Maximum-intensity projection")
    (picture,) = (
        await member.http.get(f"{member.url}/assets", params={"seriesId": derived["id"]})
    ).json()["items"]
    png = await member.read_asset(picture["id"])
    assert png.startswith(b"\x89PNG\r\n\x1a\n")

    # Another processor reads it under a grant: the member re-seals the keys it opened.
    reader_keys = ProcessorKeys.generate()
    reader_id, reader_token = await member.register(reader_keys, READER, "reader")
    picture_key = open_key(
        member.epoch_private(1),
        base64.b64decode(picture["encMeta"]["sealedKey"]),
        purpose="object-key",
        subject_id=picture["id"],
        epoch=1,
    )
    reading = await member.job(
        reader_keys,
        reader_id,
        derived["id"],
        [derived["id"], picture["id"]],
        b'{"threshold":1}',
        granted={derived["id"]: series_key, picture["id"]: picture_key},
    )
    seen: dict[str, Any] = {}

    def read(job: Job) -> None:
        (target,) = job.targets_as("series")
        (image,) = target.assets
        seen["meta"], seen["asset"] = target.meta, image.meta
        seen["bytes"] = image.read_bytes()

    reader = await replace(
        setup, keys=reader_keys, processor_id=reader_id, token=reader_token
    ).runner(read, descriptor=READER)
    await reader.run(max_jobs=1)
    assert (await member.job_detail(reading))["status"] == "succeeded"
    assert seen["meta"]["derivedFrom"]["series"] == series
    assert seen["asset"]["format"] == "png" and seen["bytes"] == png
