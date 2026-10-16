"""Live cross-check: Python encrypts fresh objects that TypeScript decrypts, and the reverse.

Needs Node.js and ``pnpm install``. Without them the test is skipped, unless
``YGG_REQUIRE_INTEROP=1`` (set in CI), which turns the skip into a failure.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

from yggdrasil_processor import crypto
from yggdrasil_processor.keys import ProcessorKeys

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "packages" / "crypto" / "scripts" / "interop.ts"
NODE = shutil.which("node")


def _run_typescript(payload: dict[str, Any]) -> dict[str, Any]:
    if NODE is None or not (ROOT / "packages" / "crypto" / "node_modules").is_dir():
        reason = "needs Node.js and pnpm install"
        if os.environ.get("YGG_REQUIRE_INTEROP") == "1":
            pytest.fail(reason)
        pytest.skip(reason)
    result = subprocess.run(  # noqa: S603 - fixed script, trusted input
        [NODE, str(SCRIPT)],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        check=True,
        timeout=120,
    )
    output: dict[str, Any] = json.loads(result.stdout)
    return output


def test_python_and_typescript_interoperate() -> None:
    assets = []
    for i, size in enumerate([0, 1, 65535, 65536 * 3 + 1]):
        key, asset_id, plaintext = crypto.random_object_key(), crypto.uuid7(), os.urandom(size)
        container = b"".join(
            crypto.encrypt_asset(
                key,
                asset_id,
                epoch=i + 1,
                key_mode="sealed" if i % 2 else "derived",
                plaintext_length=size,
                source=[plaintext[:1000], plaintext[1000:]],
            )
        )
        assets.append(
            (plaintext, {"key": key.hex(), "assetId": asset_id, "container": container.hex()})
        )

    small = []
    for revision, object_type in [(0, "job-parameters"), (2, "annotation-draft")]:
        key, object_id, plaintext = crypto.random_object_key(), crypto.uuid7(), os.urandom(77)
        sealed = crypto.seal_small_object(
            key, plaintext, object_type=object_type, object_id=object_id, revision=revision
        )
        small.append(
            (
                plaintext,
                {
                    "key": key.hex(),
                    "type": object_type,
                    "objectId": object_id,
                    "revision": revision,
                    "sealed": sealed.hex(),
                },
            )
        )

    root = os.urandom(32)
    sealed_keys = []
    for purpose in [
        "object-key",
        "object-key-grant",
        "bound-object-key-grant",
        "bound-epoch-key",
        "export-key-grant",
    ]:
        private_key, key, subject = (
            crypto.random_object_key(),
            crypto.random_object_key(),
            crypto.uuid7(),
        )
        bound_root = root if purpose in crypto.BOUND_PURPOSES else None
        export_id = crypto.uuid7() if purpose in crypto.EXPORT_PURPOSES else None
        context: dict[str, Any] = {"purpose": purpose, "subject_id": subject, "epoch": 9}
        sealed = crypto.seal_key(
            crypto.public_key_of(private_key),
            key,
            **context,
            root=bound_root,
            export_id=export_id,
        )
        sealed_keys.append(
            (
                key,
                {
                    "recipientPrivateKey": private_key.hex(),
                    "purpose": purpose,
                    "subjectId": subject,
                    "epoch": 9,
                    "root": None if bound_root is None else bound_root.hex(),
                    "exportId": export_id,
                    "sealed": sealed.hex(),
                },
            )
        )

    project = crypto.uuid7()
    contexts: list[tuple[crypto.BoundContext, dict[str, str | None]]] = [
        (
            crypto.BoundContext.entity_meta(project, "patient", None),
            {"kind": "patient", "parentId": None},
        ),
        (
            crypto.BoundContext.entity_meta(project, "asset", parent := crypto.uuid7()),
            {"kind": "asset", "parentId": parent},
        ),
        (
            crypto.BoundContext.annotation_payload(
                project, "series", target := crypto.uuid7(), "seg@2"
            ),
            {"targetKind": "series", "targetId": target, "task": "seg@2"},
        ),
        (crypto.BoundContext.job_log(project, job := crypto.uuid7()), {"jobId": job}),
        (crypto.BoundContext.project_text("project-secret", project), {}),
        (crypto.BoundContext.job_parameters(project, job2 := crypto.uuid7()), {"jobId": job2}),
        (
            crypto.BoundContext.export_parameters(project, export := crypto.uuid7(), "worker"),
            {"exportId": export, "destination": "worker"},
        ),
    ]
    bound = []
    for revision, (bound_context, fields) in enumerate(contexts):
        key, object_id, plaintext = crypto.random_object_key(), crypto.uuid7(), os.urandom(33)
        sealed = crypto.seal_bound_object(
            key, plaintext, bound_context, object_id=object_id, revision=revision
        )
        bound.append(
            (
                plaintext,
                {
                    "key": key.hex(),
                    "context": {"type": bound_context.type, "projectId": project, **fields},
                    "objectId": object_id,
                    "revision": revision,
                    "sealed": sealed.hex(),
                },
            )
        )

    processor = ProcessorKeys.generate()
    processor_id = crypto.uuid7()
    outputs = []
    for i, output_type in enumerate(["asset", "annotation-payload", "job-log", "entity-meta"]):
        output = crypto.Output(
            processor_id=processor_id,
            type=output_type,
            object_id=crypto.uuid7(),
            revision=i,
            epoch=1 + i,
            sealed_key=os.urandom(80),
            content=os.urandom(37 + i),
            statement_hash=os.urandom(32) if i % 2 == 0 else None,
        )
        outputs.append(
            {
                "processorId": processor_id,
                "publicKey": processor.ed25519.hex(),
                "root": root.hex(),
                "type": output_type,
                "objectId": output.object_id,
                "revision": output.revision,
                "epoch": output.epoch,
                "sealedKey": output.sealed_key.hex(),
                "content": output.content.hex(),
                "statementHash": (
                    None if output.statement_hash is None else output.statement_hash.hex()
                ),
                "signature": crypto.sign_output(processor.ed25519_seed, root, output).hex(),
            }
        )

    # Statements (YGG1 1.3 §6.3) a member's identity signs here, which TypeScript verifies.
    member = ProcessorKeys.generate()  # an Ed25519 seed and key, as an identity has
    member_id = crypto.uuid7()
    parameters = crypto.StatementParameters(crypto.uuid7(), 2, os.urandom(32))
    export_fields = crypto.ExportStatement(
        root, crypto.uuid7(), member_id, crypto.uuid7(), "host", 30, parameters
    )
    job_fields = crypto.JobStatement(
        root,
        crypto.uuid7(),
        member_id,
        crypto.uuid7(),
        (crypto.StatementTarget("asset", crypto.uuid7()),),
        parameters,
        None,
    )
    hex_parameters: dict[str, Any] = {
        "id": parameters.id,
        "epoch": 2,
        "sha256": parameters.sha256.hex(),
    }
    statements = []
    signed_statements: list[tuple[str, tuple[bytes, bytes], dict[str, Any]]] = [
        (
            "export",
            crypto.sign_export_statement(member.ed25519_seed, export_fields),
            {
                "exportId": export_fields.export_id,
                "workerId": export_fields.worker_id,
                "destination": "host",
                "days": 30,
                "parameters": hex_parameters,
            },
        ),
        (
            "job",
            crypto.sign_job_statement(member.ed25519_seed, job_fields),
            {
                "jobId": job_fields.job_id,
                "processorId": job_fields.processor_id,
                "targets": [{"kind": "asset", "id": job_fields.targets[0].id}],
                "parameters": hex_parameters,
                "grants": None,
            },
        ),
    ]
    for kind, (data, signature), fields in signed_statements:
        statements.append(
            {
                "kind": kind,
                "root": root.hex(),
                "signer": member_id,
                "publicKey": member.ed25519.hex(),
                "statement": data.hex(),
                "signature": signature.hex(),
                "fields": fields,
            }
        )

    out = _run_typescript(
        {
            "assets": [a for _, a in assets],
            "small": [s for _, s in small],
            "sealedKeys": [k for _, k in sealed_keys],
            "bound": [b for _, b in bound],
            "outputs": outputs,
            "statements": statements,
        }
    )

    # TypeScript opened what Python sealed.
    assert out["opened"]["assets"] == [p.hex() for p, _ in assets]
    assert out["opened"]["small"] == [p.hex() for p, _ in small]
    assert out["opened"]["sealedKeys"] == [k.hex() for k, _ in sealed_keys]
    assert out["opened"]["bound"] == [p.hex() for p, _ in bound]
    assert out["opened"]["outputs"] == ["verified"] * 4
    assert out["opened"]["statements"] == ["verified"] * 2

    # Python opens what TypeScript sealed.
    fresh = out["fresh"]
    assert len(fresh["assets"]) == 4
    for a in fresh["assets"]:
        plaintext = crypto.decrypt_asset(
            bytes.fromhex(a["key"]), a["assetId"], bytes.fromhex(a["container"])
        )
        assert plaintext.hex() == a["plaintext"]
    for s in fresh["small"]:
        opened = crypto.open_small_object(
            bytes.fromhex(s["key"]),
            bytes.fromhex(s["sealed"]),
            object_type=s["type"],
            object_id=s["objectId"],
            revision=s["revision"],
        )
        assert opened.hex() == s["plaintext"]
    for k in fresh["sealedKeys"]:
        opened = crypto.open_key(
            bytes.fromhex(k["recipientPrivateKey"]),
            bytes.fromhex(k["sealed"]),
            purpose=k["purpose"],
            subject_id=k["subjectId"],
            epoch=k["epoch"],
            root=None if k["root"] is None else bytes.fromhex(k["root"]),
            export_id=k["exportId"],
        )
        assert opened.hex() == k["key"]
    assert len(fresh["sealedKeys"]) == 5
    for b in fresh["bound"]:
        raw = b["context"]
        bound_context = crypto.BoundContext(
            type=raw["type"],
            project_id=raw["projectId"],
            kind=raw.get("kind"),
            parent_id=raw.get("parentId"),
            target_kind=raw.get("targetKind"),
            target_id=raw.get("targetId"),
            task=raw.get("task"),
            job_id=raw.get("jobId"),
            export_id=raw.get("exportId"),
            destination=raw.get("destination"),
        )
        opened = crypto.open_bound_object(
            bytes.fromhex(b["key"]),
            bytes.fromhex(b["sealed"]),
            bound_context,
            object_id=b["objectId"],
            revision=b["revision"],
        )
        assert opened.hex() == b["plaintext"]
    assert len(fresh["bound"]) == 6
    for o in fresh["outputs"]:
        crypto.verify_output_signature(
            bytes.fromhex(o["publicKey"]),
            bytes.fromhex(o["root"]),
            crypto.Output(
                processor_id=o["processorId"],
                type=o["type"],
                object_id=o["objectId"],
                revision=o["revision"],
                epoch=o["epoch"],
                sealed_key=bytes.fromhex(o["sealedKey"]),
                content=bytes.fromhex(o["content"]),
                statement_hash=(
                    None if o["statementHash"] is None else bytes.fromhex(o["statementHash"])
                ),
            ),
            bytes.fromhex(o["signature"]),
        )
    assert len(fresh["outputs"]) == 4
    for st in fresh["statements"]:
        state = crypto.LogState(
            crypto.uuid7(),
            bytes.fromhex(st["root"]),
            1,
            bytes(32),
            members={
                st["signer"]: crypto.Member("admin", bytes(32), bytes.fromhex(st["publicKey"]))
            },
        )
        f = st["fields"]
        p = f["parameters"]
        parameters_of = (
            None
            if p is None
            else crypto.StatementParameters(p["id"], p["epoch"], bytes.fromhex(p["sha256"]))
        )
        data, signature = bytes.fromhex(st["statement"]), bytes.fromhex(st["signature"])
        if st["kind"] == "export":
            assert parameters_of is not None
            verified: Any = crypto.verify_export_statement(
                state,
                data,
                signature,
                export_id=f["exportId"],
                worker_id=f["workerId"],
                destination=f["destination"],
                days=f["days"],
                parameters=parameters_of,
            )
        else:
            grants = f["grants"]
            verified = crypto.verify_job_statement(
                state,
                data,
                signature,
                job_id=f["jobId"],
                processor_id=f["processorId"],
                targets=[crypto.StatementTarget(t["kind"], t["id"]) for t in f["targets"]],
                parameters=parameters_of,
                grants=(
                    None
                    if grants is None
                    else crypto.GrantsDigest(grants["count"], bytes.fromhex(grants["sha256"]))
                ),
            )
        assert verified.signer == st["signer"]
    assert len(fresh["statements"]) == 2
