"""``ygg-processor pair``: enter the admin's code, wait, check the log against the root that
arrives, keep the token, print the settings. The server is ``FakeApi`` with the two pairing
routes added; the live server's side is in apps/api/tests/test_pairings.py."""

from __future__ import annotations

import base64
import json
import stat
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fake_api import DESCRIPTOR_BYTES, FakeApi, b64, problem

from yggdrasil_processor import cli, pairing
from yggdrasil_processor.crypto import uuid7, verify_processor_claim
from yggdrasil_processor.keys import ProcessorKeys

CODE = "ABCD-2345"
URL = "https://api.test"


@dataclass
class PairingFake:
    """``FakeApi`` plus a pairing whose admin registers on the ``ready_after``-th collection."""

    api: FakeApi = field(default_factory=FakeApi)
    pairing: str = field(default_factory=uuid7)
    ready_after: int = 2
    root: bytes | None = None
    """The root the pairing hands over (the project's unless set)."""
    redeemed: dict[str, Any] = field(default_factory=dict)
    collections: int = 0

    def handle(self, request: httpx2.Request) -> httpx2.Response:
        path = request.url.path
        if path == "/v1/processors/pairings/redeem":
            body = json.loads(request.content)
            if pairing.normalize(body["code"]) != pairing.normalize(CODE):
                return problem(404, "invalid-code")
            self.redeemed = body
            return httpx2.Response(
                200,
                json={
                    "pairing": self.pairing,
                    "project": self.api.project,
                    "expiresAt": "2026-11-21T11:00:00Z",
                },
            )
        if path == f"/v1/processors/pairings/{self.pairing}/collect":
            body = json.loads(request.content)
            claim = verify_processor_claim(
                base64.b64decode(body["claim"]), base64.b64decode(body["signature"])
            )
            assert claim.origin == URL
            assert b64(claim.ed25519) == self.redeemed["publicKeys"]["ed25519"]
            self.collections += 1
            common = {"expiresAt": "2026-11-21T11:00:00Z", "project": self.api.project}
            if self.collections < self.ready_after:
                return httpx2.Response(200, json={"status": "entered", **common})
            return httpx2.Response(
                200,
                json={
                    "status": "connected",
                    **common,
                    "processor": self.api.processor_id,
                    "token": self.api.token,
                    "root": b64(self.root or self.api.root),
                },
            )
        return self.api.handle(request)


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> PairingFake:
    found = PairingFake()
    real = httpx2.AsyncClient

    def client(**kwargs: Any) -> httpx2.AsyncClient:
        base = kwargs.get("base_url")
        transport = httpx2.MockTransport(found.handle)
        return real(transport=transport, base_url=str(base)) if base else real(transport=transport)

    monkeypatch.setattr(httpx2, "AsyncClient", client)
    monkeypatch.setattr(pairing, "INTERVAL", 0)
    return found


def files(tmp_path: Path, keys: ProcessorKeys | None) -> tuple[Path, Path]:
    keys_file = tmp_path / "processor-keys.json"
    if keys is not None:
        keys.save(keys_file)
    descriptor = tmp_path / "descriptor.json"
    descriptor.write_bytes(DESCRIPTOR_BYTES)
    return keys_file, descriptor


def pair_args(keys_file: Path, descriptor: Path, *extra: str) -> list[str]:
    return [
        "pair",
        CODE.lower(),
        "--url",
        URL,
        "--keys",
        str(keys_file),
        "--descriptor",
        str(descriptor),
        *extra,
    ]


def test_pairing_prints_the_run_settings(
    fake: PairingFake, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    keys_file, descriptor = files(tmp_path, fake.api.keys)
    assert cli.main(pair_args(keys_file, descriptor)) == 0
    assert base64.b64decode(fake.redeemed["descriptorBytes"]) == DESCRIPTOR_BYTES
    assert fake.redeemed["publicKeys"] == fake.api.keys.public_keys()
    assert fake.redeemed["kind"] == "processor"
    assert fake.collections == 2
    out, err = capsys.readouterr()
    assert "Waiting for the project admin" in err
    printed = out.split()
    assert printed[:3] == ["ygg-processor", "run", "<module:function>"]
    settings = dict(zip(printed[3::2], printed[4::2], strict=True))
    assert settings["--processor"] == fake.api.processor_id
    assert settings["--root"] == fake.api.root.hex()
    token_file = Path(settings["--token-file"])
    assert token_file == tmp_path / "processor-keys.token"
    assert token_file.read_text().strip() == fake.api.token
    assert stat.S_IMODE(token_file.stat().st_mode) == 0o600
    # The log was checked and pinned under the root that arrived.
    assert (tmp_path / "processor-keys.trust.json").exists()
    # `check` passes with exactly the printed settings.
    check = ["check", *[arg for item in settings.items() for arg in item]]
    assert cli.main(check) == 0


def test_a_root_given_by_the_admin_must_match(fake: PairingFake, tmp_path: Path) -> None:
    keys_file, descriptor = files(tmp_path, fake.api.keys)
    fake.root = bytes(32)
    assert cli.main(pair_args(keys_file, descriptor, "--root", fake.api.root.hex())) == 3
    assert not (tmp_path / "processor-keys.token").exists()


def test_a_forged_root_is_refused(fake: PairingFake, tmp_path: Path) -> None:
    """The log must have the root that arrived: a server that hands over another one, without
    the operator's own copy to compare, still fails the check and no token is kept."""
    keys_file, descriptor = files(tmp_path, fake.api.keys)
    fake.root = bytes(32)
    assert cli.main(pair_args(keys_file, descriptor)) == 3
    assert not (tmp_path / "processor-keys.token").exists()


def test_new_keys_are_made_and_must_be_the_registered_ones(
    fake: PairingFake, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    keys_file, descriptor = files(tmp_path, None)
    # The fake's registration names its own keys, not the ones just made: refused.
    assert cli.main(pair_args(keys_file, descriptor)) == 3
    made = ProcessorKeys.load(keys_file)
    assert fake.redeemed["publicKeys"] == made.public_keys()
    assert stat.S_IMODE(keys_file.stat().st_mode) == 0o600
    assert "Made new keys" in capsys.readouterr().err
    assert not (tmp_path / "processor-keys.token").exists()


def test_a_wrong_code_says_what_to_do(
    fake: PairingFake, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    keys_file, descriptor = files(tmp_path, fake.api.keys)
    args = pair_args(keys_file, descriptor)
    args[1] = "WXYZ-9999"
    assert cli.main(args) == 4
    assert "ask the project admin for a new one" in capsys.readouterr().err


def test_the_export_worker_pairs_with_its_shipped_descriptor(
    fake: PairingFake, tmp_path: Path
) -> None:
    from yggdrasil_processor.export import DESCRIPTOR
    from yggdrasil_processor.export import cli as export_cli

    keys_file = tmp_path / "processor-keys.json"
    fake.api.keys.save(keys_file)
    # The fake registered another descriptor: the check refuses, but the pairing sent the
    # shipped one as an export worker.
    code = export_cli.main(["pair", CODE, "--url", URL, "--keys", str(keys_file)])
    assert code == 3
    assert fake.redeemed["kind"] == "export-worker"
    assert base64.b64decode(fake.redeemed["descriptorBytes"]) == DESCRIPTOR.read_bytes()
