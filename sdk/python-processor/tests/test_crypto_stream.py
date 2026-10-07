"""Streaming encryption with bounded memory, range reads and argument checks."""

from __future__ import annotations

import hashlib
import os
import re
import tracemalloc
from collections.abc import Iterator
from typing import Any

import pytest

from yggdrasil_processor import crypto

MIB = 1 << 20


def test_encrypts_200_mib_with_bounded_memory_then_reads_a_middle_chunk() -> None:
    length = 200 * MIB + 12_345
    middle = 1601  # inside block 100

    def source() -> Iterator[bytes]:
        sent, j = 0, 0
        while sent < length:
            size = min(MIB, length - sent)
            yield bytes([j % 251]) * size
            sent += size
            j += 1

    key, asset_id = crypto.random_object_key(), crypto.uuid7()
    header = b""
    middle_chunk = b""
    total = 0
    tracemalloc.start()
    try:
        parts = crypto.encrypt_asset(
            key, asset_id, epoch=1, key_mode="sealed", plaintext_length=length, source=source()
        )
        for index, part in enumerate(parts, start=-1):
            if index == -1:
                header = part
            elif index == middle:
                middle_chunk = part
            total += len(part)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    parsed = crypto.parse_asset_header(header)
    assert total == parsed.container_length
    assert peak < 16 * MIB
    plaintext = crypto.decrypt_chunk(key, asset_id, parsed, middle, middle_chunk)
    assert plaintext == bytes([middle // 16 % 251]) * crypto.CHUNK_SIZE
    assert parsed.chunks_for_range(
        middle * crypto.CHUNK_SIZE + 5, middle * crypto.CHUNK_SIZE + 6
    ) == (
        middle,
        middle,
    )


def _encrypt(plaintext: bytes, **overrides: Any) -> tuple[bytes, str, bytes]:
    args: dict[str, Any] = {
        "key": crypto.random_object_key(),
        "asset_id": crypto.uuid7(),
        "epoch": 1,
        "key_mode": "derived",
        "plaintext_length": len(plaintext),
        "source": [plaintext],
    }
    args.update(overrides)
    container = b"".join(crypto.encrypt_asset(**args))
    return args["key"], args["asset_id"], container


def test_round_trip_uses_a_fresh_nonce_prefix() -> None:
    plaintext = os.urandom(70_000)
    key, asset_id, a = _encrypt(plaintext)
    _, _, b = _encrypt(plaintext, key=key, asset_id=asset_id)
    assert a != b
    assert crypto.decrypt_asset(key, asset_id, a) == plaintext


@pytest.mark.parametrize("declared", [4, 6])
def test_source_must_match_declared_length(declared: int) -> None:
    with pytest.raises(crypto.Ygg1Error) as error:
        _encrypt(bytes(5), plaintext_length=declared)
    assert error.value.code == "invalid-argument"


@pytest.mark.parametrize(
    "override",
    [
        {"key": bytes(31)},
        {"asset_id": "0190f8a4-7c1e-4b2a-8f3d-1c2b3a4d5e6f"},
        {"asset_id": "0190F8A4-7C1E-7B2A-8F3D-1C2B3A4D5E6F"},
        {"epoch": 0},
        {"epoch": 2**32},
        {"epoch": True},
        {"plaintext_length": -1},
        {"plaintext_length": 2**53},
        {"key_mode": "other"},
    ],
)
def test_rejects_bad_arguments(override: dict[str, Any]) -> None:
    with pytest.raises(crypto.Ygg1Error) as error:
        _encrypt(b"", **override)
    assert error.value.code == "invalid-argument"


def test_range_reads_check_index_and_length() -> None:
    key, asset_id, container = _encrypt(bytes(crypto.CHUNK_SIZE + 1))
    header = crypto.parse_asset_header(container)
    start, end = header.chunk_span(1)
    assert end == len(container)
    for index, chunk in [(2, bytes(17)), (1, container[start : end - 1])]:
        with pytest.raises(crypto.Ygg1Error) as error:
            crypto.decrypt_chunk(key, asset_id, header, index, chunk)
        assert error.value.code == "malformed"
    first = container[37 : 37 + crypto.CHUNK_SIZE + 16]
    assert crypto.decrypt_chunk(key, asset_id, header, 0, first) == bytes(crypto.CHUNK_SIZE)


@pytest.mark.parametrize("object_type", ["", "Entity", "a" * 33, "entity meta"])
def test_small_object_types_are_restricted(object_type: str) -> None:
    with pytest.raises(crypto.Ygg1Error) as error:
        crypto.seal_small_object(
            crypto.random_object_key(), b"", object_type=object_type, object_id=crypto.uuid7()
        )
    assert error.value.code == "invalid-argument"


@pytest.mark.parametrize("object_type", sorted(crypto.BOUND_TYPES))
def test_version_1_refuses_the_context_bound_types(object_type: str) -> None:
    key = crypto.random_object_key()
    v1 = crypto.seal_small_object(key, b"", object_type="job-parameters", object_id=crypto.uuid7())
    with pytest.raises(crypto.Ygg1Error) as sealing:
        crypto.seal_small_object(key, b"", object_type=object_type, object_id=crypto.uuid7())
    with pytest.raises(crypto.Ygg1Error) as opening:
        crypto.open_small_object(key, v1, object_type=object_type, object_id=crypto.uuid7())
    assert (sealing.value.code, opening.value.code) == ("invalid-argument", "invalid-argument")


def test_uuid7() -> None:
    ids = {crypto.uuid7() for _ in range(1000)}
    assert len(ids) == 1000
    pattern = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
    assert all(pattern.fullmatch(i) for i in ids)


def test_decrypts_200_mib_as_a_stream_with_bounded_memory() -> None:
    length = 200 * MIB + 777
    key, asset_id = crypto.random_object_key(), crypto.uuid7()

    def source() -> Iterator[bytes]:
        sent, j = 0, 0
        while sent < length:
            size = min(MIB, length - sent)
            yield bytes([j % 251]) * size
            sent += size
            j += 1

    def container() -> Iterator[bytes]:
        yield from crypto.encrypt_asset(
            key, asset_id, epoch=3, key_mode="sealed", plaintext_length=length, source=source()
        )

    expected = hashlib.sha256()
    for block in source():
        expected.update(block)
    got = hashlib.sha256()
    total = 0
    tracemalloc.start()
    try:
        for part in crypto.decrypt_asset_stream(key, asset_id, container()):
            got.update(part)
            total += len(part)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert total == length
    assert got.digest() == expected.digest()
    assert peak < 16 * MIB


def test_stream_decryption_refuses_truncated_and_extended_containers() -> None:
    key, asset_id, container = _encrypt(os.urandom(crypto.CHUNK_SIZE + 10))
    cases = [container[:20], container[:-1], container + b"x", container[:-17]]
    for data in cases:
        with pytest.raises(crypto.Ygg1Error) as error:
            b"".join(crypto.decrypt_asset_stream(key, asset_id, [data]))
        assert error.value.code == "malformed"
    with pytest.raises(crypto.Ygg1Error) as error:
        list(crypto.decrypt_asset_stream(key, asset_id, [container], length=len(container) + 1))
    assert error.value.code == "malformed"
    with pytest.raises(crypto.Ygg1Error) as error:
        crypto.decrypt_asset_stream(bytes(31), asset_id, [container])
    assert error.value.code == "invalid-argument"
    assert b"".join(crypto.decrypt_asset_stream(key, asset_id, [b"", container, b""])) == (
        crypto.decrypt_asset(key, asset_id, container)
    )
