"""Processor keys files."""

from __future__ import annotations

import base64
import json
import stat
from pathlib import Path

import pytest

from yggdrasil_processor.keys import KeyFileError, ProcessorKeys


def test_generate_save_load(tmp_path: Path) -> None:
    keys = ProcessorKeys.generate()
    path = tmp_path / "keys.json"
    keys.save(path)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert ProcessorKeys.load(path) == keys
    public = keys.public_keys()
    assert base64.b64decode(public["x25519"]) == keys.x25519
    assert base64.b64decode(public["ed25519"]) == keys.ed25519
    with pytest.raises(KeyFileError, match="refusing to overwrite"):
        ProcessorKeys.generate().save(path)
    other = ProcessorKeys.generate()
    other.save(path, overwrite=True)
    assert ProcessorKeys.load(path) == other


def test_bad_files(tmp_path: Path) -> None:
    path = tmp_path / "keys.json"
    with pytest.raises(KeyFileError, match="cannot read"):
        ProcessorKeys.load(path)
    path.write_text("[]")
    with pytest.raises(KeyFileError, match="not a processor keys file"):
        ProcessorKeys.load(path)
    document = ProcessorKeys.generate().to_json()
    document["x25519"]["public"] = ProcessorKeys.generate().to_json()["x25519"]["public"]
    path.write_text(json.dumps(document))
    with pytest.raises(KeyFileError, match="do not match"):
        ProcessorKeys.load(path)
    document = ProcessorKeys.generate().to_json()
    document["ed25519"]["seed"] = "AAAA"
    path.write_text(json.dumps(document))
    with pytest.raises(KeyFileError, match="32 bytes"):
        ProcessorKeys.load(path)
