"""Loading and mutating the shared YGG1 test vectors (specs/ygg1 §9)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from yggdrasil_processor.crypto import CHUNK_SIZE, HEADER_BYTES, TAG_BYTES

VECTORS = Path(__file__).resolve().parents[3] / "specs" / "ygg1" / "vectors"


def load(name: str) -> dict[str, Any]:
    data: dict[str, Any] = json.loads((VECTORS / name).read_text("utf-8"))
    return data


def by_name(vectors: list[dict[str, Any]], name: str) -> dict[str, Any]:
    return next(v for v in vectors if v["name"] == name)


def pattern(start: int, length: int) -> bytes:
    """The vector plaintext pattern: byte k is k mod 251."""
    return bytes((start + i) % 251 for i in range(length))


def _chunk_start(index: int) -> int:
    return HEADER_BYTES + index * (CHUNK_SIZE + TAG_BYTES)


def apply_mutations(data: bytes, mutations: list[dict[str, Any]]) -> bytes:
    out = bytearray(data)
    for m in mutations:
        if m["op"] == "truncate":
            del out[m["length"] :]
        elif m["op"] == "swapChunks":
            size = CHUNK_SIZE + TAG_BYTES
            a, b = _chunk_start(m["a"]), _chunk_start(m["b"])
            chunk_a, chunk_b = out[a : a + size], out[b : b + size]
            assert len(chunk_a) == len(chunk_b) == size
            out[a : a + size], out[b : b + size] = chunk_b, chunk_a
        elif m["op"] == "splice":
            offset = m["offset"]
            out[offset : offset + m["deleteCount"]] = bytes.fromhex(m["insert"])
        else:
            raise ValueError(m["op"])
    return bytes(out)
