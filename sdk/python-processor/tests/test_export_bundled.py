"""The hosting server's export worker (WP-54e), without a server: its keys in the state directory,
the storage endpoint that keeps a presigned URL's Host, the health check and the CLI's settings.

The real server runs the bundled worker in `apps/api/tests/test_export_deployments.py`.
"""

from __future__ import annotations

import asyncio
import json
import os
import stat
from pathlib import Path

import httpx2
import pytest
from test_export import schema

from yggdrasil_processor.export.bundled import (
    BUNDLED_DESCRIPTOR,
    BundledWorker,
    StorageEndpoint,
    alive_age,
    load_or_create_keys,
)
from yggdrasil_processor.export.cli import main as cli_main
from yggdrasil_processor.export.worker import DESCRIPTOR, WorkerSettings


def test_the_bundled_descriptor_offers_the_host_only() -> None:
    bundled = json.loads(BUNDLED_DESCRIPTOR.read_bytes())
    shipped = json.loads(DESCRIPTOR.read_bytes())
    assert list(schema("urn:ygg:schema:export:worker-descriptor:1").iter_errors(bundled)) == []
    assert bundled["destinations"] == ["host"]
    assert (bundled["id"], bundled["version"], bundled["formats"]) == (
        shipped["id"],
        shipped["version"],
        shipped["formats"],
    )


def test_keys_are_made_once_in_the_state_directory(tmp_path: Path) -> None:
    keys, new = load_or_create_keys(tmp_path)
    assert new
    path = tmp_path / "export-worker-keys.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    again, new = load_or_create_keys(tmp_path)
    assert not new and again == keys


def test_the_storage_endpoint_keeps_the_signed_host() -> None:
    asyncio.run(_storage_endpoint())


async def _storage_endpoint() -> None:
    seen: list[httpx2.Request] = []

    def answer(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        return httpx2.Response(200, content=b"ok")

    transport = StorageEndpoint("http://garage:3900", httpx2.MockTransport(answer))
    async with httpx2.AsyncClient(transport=transport) as http:
        response = await http.get(
            "https://ygg-data.example.org:8443/ygg/exports/x?X-Amz-Signature=s"
        )
    assert response.content == b"ok"
    (request,) = seen
    assert str(request.url) == "http://garage:3900/ygg/exports/x?X-Amz-Signature=s"
    assert request.headers["host"] == "ygg-data.example.org:8443"
    with pytest.raises(ValueError):
        StorageEndpoint("garage:3900")


def test_the_bundled_worker_writes_to_the_host_only(tmp_path: Path) -> None:
    asyncio.run(_host_only(tmp_path))


async def _host_only(tmp_path: Path) -> None:
    async with httpx2.AsyncClient(base_url="https://api.test") as http:
        with pytest.raises(ValueError, match="host's export storage"):
            BundledWorker(
                token="t",  # noqa: S106
                state_dir=tmp_path,
                api=http,
                settings=WorkerSettings(output_dir=tmp_path),
            )
        worker = BundledWorker(token="t", state_dir=tmp_path, api=http)  # noqa: S106
        assert worker.descriptor == BUNDLED_DESCRIPTOR.read_bytes()
        assert (tmp_path / "trust").is_dir()
        root = bytes(range(32))
        first = worker.worker_for("0192f0c4-0005-7a51-9b3e-5c2a1f0e0005", root)
        assert worker.worker_for("0192f0c4-0005-7a51-9b3e-5c2a1f0e0005", root) is first
        assert first.runner.state_path == (
            tmp_path / "trust" / "0192f0c4-0005-7a51-9b3e-5c2a1f0e0005.json"
        )
        assert first.runner.root == root


def test_health_follows_the_alive_mark(tmp_path: Path) -> None:
    assert alive_age(tmp_path) is None
    assert cli_main(["health", "--state-dir", str(tmp_path)]) == 1
    (tmp_path / "alive").touch()
    assert (alive_age(tmp_path) or 0) < 5
    assert cli_main(["health", "--state-dir", str(tmp_path)]) == 0
    old = os.stat(tmp_path / "alive").st_mtime - 600
    os.utime(tmp_path / "alive", (old, old))
    assert cli_main(["health", "--state-dir", str(tmp_path)]) == 1


def test_bundled_needs_its_token_and_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    for name in ("TOKEN", "TOKEN_FILE", "URL", "STATE_DIR"):
        monkeypatch.delenv(f"YGG_EXPORT_WORKER_{name}", raising=False)
    assert cli_main(["bundled", "--url", "http://api:8000", "--state-dir", str(tmp_path)]) == 2
    assert "instance token is missing" in capsys.readouterr().err
    token = tmp_path / "token"
    token.write_text("secret\n")
    missing = tmp_path / "absent"
    code = cli_main(
        ["bundled", "--url", "http://api", "--token-file", str(token), "--state-dir", str(missing)]
    )
    assert code == 2
    assert "not a directory" in capsys.readouterr().err
