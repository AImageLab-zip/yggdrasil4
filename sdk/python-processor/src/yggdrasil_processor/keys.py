"""A processor's own keys (processor API §2.1): an X25519 keypair, to which triggering clients
seal input keys, and an Ed25519 keypair. Both public keys go into the admin-signed registration.

``ygg-processor keygen`` writes them to a JSON file readable only by its owner and prints the
public keys in the shape of a registration request's ``publicKeys``.
"""

from __future__ import annotations

import base64
import json
import os
import stat
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from nacl.public import PrivateKey
from nacl.signing import SigningKey

__all__ = ["KeyFileError", "ProcessorKeys"]

_FORMAT = "yggdrasil-processor-keys"
_VERSION = 1


class KeyFileError(Exception):
    """The keys file is missing, unreadable or not a processor keys file."""


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _unb64(value: object, length: int, what: str) -> bytes:
    if not isinstance(value, str):
        raise KeyFileError(f"{what} is missing")
    try:
        raw = base64.b64decode(value, validate=True)
    except ValueError:
        raise KeyFileError(f"{what} is not base64") from None
    if len(raw) != length:
        raise KeyFileError(f"{what} is not {length} bytes")
    return raw


@dataclass(frozen=True)
class ProcessorKeys:
    x25519_private: bytes
    ed25519_seed: bytes

    @classmethod
    def generate(cls) -> ProcessorKeys:
        return cls(bytes(PrivateKey.generate()), bytes(SigningKey.generate()))

    @property
    def x25519(self) -> bytes:
        """The X25519 public key."""
        return bytes(PrivateKey(self.x25519_private).public_key)

    @property
    def ed25519(self) -> bytes:
        """The Ed25519 public key."""
        return bytes(SigningKey(self.ed25519_seed).verify_key)

    def public_keys(self) -> dict[str, str]:
        """The ``publicKeys`` of a registration request."""
        return {"x25519": _b64(self.x25519), "ed25519": _b64(self.ed25519)}

    def to_json(self) -> dict[str, Any]:
        return {
            "format": _FORMAT,
            "version": _VERSION,
            "x25519": {"private": _b64(self.x25519_private), "public": _b64(self.x25519)},
            "ed25519": {"seed": _b64(self.ed25519_seed), "public": _b64(self.ed25519)},
        }

    @classmethod
    def from_json(cls, document: Any) -> ProcessorKeys:
        if not isinstance(document, dict) or document.get("format") != _FORMAT:
            raise KeyFileError("not a processor keys file")
        if document.get("version") != _VERSION:
            raise KeyFileError(f"unsupported keys file version {document.get('version')!r}")
        x, ed = document.get("x25519"), document.get("ed25519")
        if not isinstance(x, dict) or not isinstance(ed, dict):
            raise KeyFileError("not a processor keys file")
        keys = cls(
            _unb64(x.get("private"), 32, "x25519.private"),
            _unb64(ed.get("seed"), 32, "ed25519.seed"),
        )
        if x.get("public") != _b64(keys.x25519) or ed.get("public") != _b64(keys.ed25519):
            raise KeyFileError("the public keys do not match the private keys")
        return keys

    def save(self, path: Path, *, overwrite: bool = False) -> None:
        """Writes the keys, readable and writable by the owner only."""
        flags = os.O_WRONLY | os.O_CREAT | (os.O_TRUNC if overwrite else os.O_EXCL)
        try:
            fd = os.open(path, flags, stat.S_IRUSR | stat.S_IWUSR)
        except FileExistsError:
            raise KeyFileError(f"{path} exists; refusing to overwrite processor keys") from None
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            json.dump(self.to_json(), out, indent=2)
            out.write("\n")

    @classmethod
    def load(cls, path: Path) -> ProcessorKeys:
        try:
            text = path.read_text(encoding="utf-8")
        except OSError as error:
            raise KeyFileError(f"cannot read {path}: {error.strerror}") from None
        try:
            document = json.loads(text)
        except ValueError:
            raise KeyFileError(f"{path} is not JSON") from None
        return cls.from_json(document)
