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
    for revision, object_type in [(0, "entity-meta"), (2, "annotation-payload")]:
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

    sealed_keys = []
    for purpose in ["object-key", "object-key-grant"]:
        private_key, key, subject = (
            crypto.random_object_key(),
            crypto.random_object_key(),
            crypto.uuid7(),
        )
        context: dict[str, Any] = {"purpose": purpose, "subject_id": subject, "epoch": 9}
        sealed = crypto.seal_key(crypto.public_key_of(private_key), key, **context)
        sealed_keys.append(
            (
                key,
                {
                    "recipientPrivateKey": private_key.hex(),
                    "purpose": purpose,
                    "subjectId": subject,
                    "epoch": 9,
                    "sealed": sealed.hex(),
                },
            )
        )

    out = _run_typescript(
        {
            "assets": [a for _, a in assets],
            "small": [s for _, s in small],
            "sealedKeys": [k for _, k in sealed_keys],
        }
    )

    # TypeScript opened what Python sealed.
    assert out["opened"]["assets"] == [p.hex() for p, _ in assets]
    assert out["opened"]["small"] == [p.hex() for p, _ in small]
    assert out["opened"]["sealedKeys"] == [k.hex() for k, _ in sealed_keys]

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
        )
        assert opened.hex() == k["key"]
