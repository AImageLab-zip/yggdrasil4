"""YGG1 data encryption (specs/ygg1, part 1): object keys, asset containers, small objects and
HPKE key sealing. The Python twin of ``packages/crypto``; both pass the shared test vectors.

Primitives come from PyNaCl (libsodium: XChaCha20-Poly1305, BLAKE2b, X25519) and pyca
``cryptography`` (SHA-256, HPKE). Every failure raises :class:`Ygg1Error`.
"""

from __future__ import annotations

import os
import re
import time
import uuid
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from typing import Literal

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, Suite
from nacl import bindings
from nacl.encoding import RawEncoder
from nacl.exceptions import CryptoError
from nacl.hash import blake2b

__all__ = [
    "CHUNK_SIZE",
    "HEADER_BYTES",
    "KEY_BYTES",
    "TAG_BYTES",
    "AssetHeader",
    "BytesLike",
    "ErrorCode",
    "KeyMode",
    "Ygg1Error",
    "decrypt_asset",
    "decrypt_chunk",
    "derive_object_key",
    "encrypt_asset",
    "key_id",
    "open_key",
    "open_small_object",
    "parse_asset_header",
    "public_key_of",
    "random_object_key",
    "seal_key",
    "seal_small_object",
    "uuid7",
]

KeyMode = Literal["derived", "sealed"]
BytesLike = bytes | bytearray | memoryview
ErrorCode = Literal["invalid-argument", "malformed", "authentication-failed"]

KEY_BYTES = 32
MAGIC = b"YGG1"
VERSION = 1
CHUNK_SIZE = 65536
TAG_BYTES = 16
HEADER_BYTES = 37
NONCE_PREFIX_BYTES = 15
MAX_EPOCH = 0xFFFF_FFFF
MAX_PLAINTEXT_LENGTH = 2**53 - 1

SMALL_OBJECT_VERSION = 1
SMALL_NONCE_BYTES = 24
SMALL_OVERHEAD = 1 + SMALL_NONCE_BYTES + TAG_BYTES

PUBLIC_KEY_BYTES = 32
ENC_BYTES = 32
SEALED_KEY_BYTES = ENC_BYTES + KEY_BYTES + TAG_BYTES

_KEY_MODE_CODES: dict[str, int] = {"derived": 1, "sealed": 2}
_UUIDV7 = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
_LABEL = re.compile(r"[a-z0-9-]{1,32}")
_OBJECT_KEY_LABEL = b"YGG1 object-key"
_SUITE = Suite(KEM.X25519, KDF.HKDF_SHA256, AEAD.CHACHA20_POLY1305)


class Ygg1Error(Exception):
    """A YGG1 failure (specs/ygg1 §5). Every failure is fatal."""

    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code: ErrorCode = code


def _invalid(message: str) -> Ygg1Error:
    return Ygg1Error("invalid-argument", message)


def _malformed(message: str) -> Ygg1Error:
    return Ygg1Error("malformed", message)


def _require_bytes(value: object, length: int, what: str) -> bytes:
    if not isinstance(value, (bytes, bytearray, memoryview)) or len(value) != length:
        raise _invalid(f"{what} must be {length} bytes")
    return bytes(value)


def _is_uint(value: object, maximum: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= maximum


def _id_bytes(object_id: str | uuid.UUID) -> bytes:
    text = str(object_id) if isinstance(object_id, uuid.UUID) else object_id
    if not isinstance(text, str) or not _UUIDV7.fullmatch(text):
        raise _invalid("object IDs must be canonical lowercase UUIDv7")
    return uuid.UUID(text).bytes


def _sha256(data: bytes) -> bytes:
    digest = hashes.Hash(hashes.SHA256())
    digest.update(data)
    return digest.finalize()


def uuid7() -> str:
    """A new UUIDv7 (RFC 9562 §5.7) in canonical lowercase form, without stdlib ``uuid.uuid7``."""
    raw = bytearray((time.time_ns() // 1_000_000 % 2**48).to_bytes(6, "big") + os.urandom(10))
    raw[6] = 0x70 | (raw[6] & 0x0F)
    raw[8] = 0x80 | (raw[8] & 0x3F)
    return str(uuid.UUID(bytes=bytes(raw)))


# Object keys (§2).


def derive_object_key(epoch_secret: bytes, object_id: str | uuid.UUID) -> bytes:
    """Object key in mode ``derived``: keyed BLAKE2b of the object ID under the epoch secret."""
    secret = _require_bytes(epoch_secret, KEY_BYTES, "epoch secret")
    message = _OBJECT_KEY_LABEL + _id_bytes(object_id)
    return blake2b(message, digest_size=KEY_BYTES, key=secret, encoder=RawEncoder)


def random_object_key() -> bytes:
    """A random 32-byte object key, for key mode ``sealed``."""
    return os.urandom(KEY_BYTES)


# Asset container (§3).


@dataclass(frozen=True)
class AssetHeader:
    raw: bytes
    """The 37 header bytes."""
    hash: bytes
    """SHA-256 of ``raw``, bound into every chunk's AAD."""
    key_mode: KeyMode
    epoch: int
    chunk_size: int
    plaintext_length: int
    nonce_prefix: bytes

    @property
    def chunk_count(self) -> int:
        return max(1, -(-self.plaintext_length // self.chunk_size))

    @property
    def container_length(self) -> int:
        """Exact container size: header, then every sealed chunk."""
        return HEADER_BYTES + self.plaintext_length + self.chunk_count * TAG_BYTES

    def chunk_plaintext_length(self, index: int) -> int:
        if index < self.chunk_count - 1:
            return self.chunk_size
        return self.plaintext_length - (self.chunk_count - 1) * self.chunk_size

    def chunk_span(self, index: int) -> tuple[int, int]:
        """Container byte range ``[start, end)`` of chunk ``index``, for an HTTP Range request."""
        if not _is_uint(index, self.chunk_count - 1):
            raise _malformed("chunk index out of range")
        start = HEADER_BYTES + index * (self.chunk_size + TAG_BYTES)
        return start, start + self.chunk_plaintext_length(index) + TAG_BYTES

    def chunks_for_range(self, start: int, end: int) -> tuple[int, int]:
        """First and last chunk holding the plaintext range ``[start, end)``; ``end > start``."""
        if not (_is_uint(start, self.plaintext_length) and _is_uint(end, self.plaintext_length)):
            raise _invalid("range outside the plaintext")
        if end <= start:
            raise _invalid("empty range")
        return start // self.chunk_size, (end - 1) // self.chunk_size


def parse_asset_header(data: BytesLike) -> AssetHeader:
    """Parses and checks the header at the start of ``data`` (at least its first 37 bytes)."""
    if len(data) < HEADER_BYTES:
        raise _malformed("container shorter than its header")
    raw = bytes(data[:HEADER_BYTES])
    if raw[:4] != MAGIC:
        raise _malformed("bad magic")
    if raw[4] != VERSION:
        raise _malformed(f"unsupported container version {raw[4]}")
    key_mode: KeyMode
    if raw[5] == 1:
        key_mode = "derived"
    elif raw[5] == 2:
        key_mode = "sealed"
    else:
        raise _malformed(f"unknown key mode {raw[5]}")
    epoch = int.from_bytes(raw[6:10], "big")
    if epoch < 1:
        raise _malformed("epoch out of range")
    chunk_size = int.from_bytes(raw[10:14], "big")
    if chunk_size != CHUNK_SIZE:
        raise _malformed(f"unsupported chunk size {chunk_size}")
    plaintext_length = int.from_bytes(raw[14:22], "big")
    if plaintext_length > MAX_PLAINTEXT_LENGTH:
        raise _malformed("plaintext length out of range")
    return AssetHeader(
        raw=raw,
        hash=_sha256(raw),
        key_mode=key_mode,
        epoch=epoch,
        chunk_size=chunk_size,
        plaintext_length=plaintext_length,
        nonce_prefix=raw[22:],
    )


def _position(index: int, last: bool) -> bytes:
    return index.to_bytes(8, "big") + (b"\x01" if last else b"\x00")


def _seal_chunk(
    key: bytes, asset_id: bytes, header: AssetHeader, index: int, last: bool, plaintext: bytes
) -> bytes:
    position = _position(index, last)
    return bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
        plaintext, MAGIC + header.hash + asset_id + position, header.nonce_prefix + position, key
    )


def decrypt_chunk(
    key: BytesLike,
    asset_id: str | uuid.UUID,
    header: AssetHeader,
    index: int,
    sealed_chunk: BytesLike,
) -> bytes:
    """Decrypts one sealed chunk fetched by range (§3.4)."""
    key = _require_bytes(key, KEY_BYTES, "key")
    asset = _id_bytes(asset_id)
    start, end = header.chunk_span(index)
    if len(sealed_chunk) != end - start:
        raise _malformed("wrong chunk length")
    position = _position(index, index == header.chunk_count - 1)
    try:
        return bindings.crypto_aead_xchacha20poly1305_ietf_decrypt(
            bytes(sealed_chunk),
            MAGIC + header.hash + asset + position,
            header.nonce_prefix + position,
            key,
        )
    except CryptoError:
        raise Ygg1Error("authentication-failed", f"chunk {index} failed authentication") from None


def decrypt_asset(key: BytesLike, asset_id: str | uuid.UUID, container: BytesLike) -> bytes:
    """Decrypts a whole container; returns all of the plaintext or raises."""
    _require_bytes(key, KEY_BYTES, "key")
    _id_bytes(asset_id)
    header = parse_asset_header(container)
    if len(container) != header.container_length:
        raise _malformed("wrong container length")
    view = memoryview(container)
    out = bytearray()
    for index in range(header.chunk_count):
        start, end = header.chunk_span(index)
        out += decrypt_chunk(key, asset_id, header, index, view[start:end])
    return bytes(out)


def _build_header(
    key_mode: KeyMode, epoch: int, plaintext_length: int, nonce_prefix: bytes
) -> bytes:
    return (
        MAGIC
        + bytes([VERSION, _KEY_MODE_CODES[key_mode]])
        + epoch.to_bytes(4, "big")
        + CHUNK_SIZE.to_bytes(4, "big")
        + plaintext_length.to_bytes(8, "big")
        + nonce_prefix
    )


def encrypt_asset(
    key: bytes,
    asset_id: str | uuid.UUID,
    *,
    epoch: int,
    key_mode: KeyMode,
    plaintext_length: int,
    source: Iterable[bytes],
    _nonce_prefix: bytes | None = None,
) -> Iterator[bytes]:
    """Encrypts an asset as it streams in (§3.5).

    Yields the header, then each sealed chunk, holding at most one chunk of plaintext. ``source``
    must deliver exactly ``plaintext_length`` bytes. ``_nonce_prefix`` is for test vectors only.
    """
    key = _require_bytes(key, KEY_BYTES, "key")
    asset = _id_bytes(asset_id)
    if not _is_uint(epoch, MAX_EPOCH) or epoch < 1:
        raise _invalid("epoch out of range")
    if key_mode not in _KEY_MODE_CODES:
        raise _invalid("unknown key mode")
    if not _is_uint(plaintext_length, MAX_PLAINTEXT_LENGTH):
        raise _invalid("plaintext length out of range")
    if _nonce_prefix is None:
        prefix = os.urandom(NONCE_PREFIX_BYTES)
    else:
        prefix = _require_bytes(_nonce_prefix, NONCE_PREFIX_BYTES, "nonce prefix")
    return _encrypt(key, asset, epoch, key_mode, plaintext_length, source, prefix)


def _encrypt(
    key: bytes,
    asset: bytes,
    epoch: int,
    key_mode: KeyMode,
    plaintext_length: int,
    source: Iterable[bytes],
    prefix: bytes,
) -> Iterator[bytes]:
    header = parse_asset_header(_build_header(key_mode, epoch, plaintext_length, prefix))
    yield header.raw
    last = header.chunk_count - 1
    buffer = bytearray()
    index = 0
    received = 0
    for block in source:
        received += len(block)
        if received > plaintext_length:
            raise _invalid("plaintext longer than declared")
        view = memoryview(block)
        offset = 0
        while offset < len(view):
            take = min(CHUNK_SIZE - len(buffer), len(view) - offset)
            buffer += view[offset : offset + take]
            offset += take
            # A full chunk is sealed at once unless it is the last one, which waits for the end.
            if len(buffer) == CHUNK_SIZE and index < last:
                yield _seal_chunk(key, asset, header, index, False, bytes(buffer))
                buffer.clear()
                index += 1
    if received != plaintext_length:
        raise _invalid("plaintext shorter than declared")
    yield _seal_chunk(key, asset, header, last, True, bytes(buffer))


# Small objects (§4).


def _small_aad(object_type: str, object_id: str | uuid.UUID, revision: int) -> bytes:
    if not isinstance(object_type, str) or not _LABEL.fullmatch(object_type):
        raise _invalid("bad object type")
    if not _is_uint(revision, 0xFFFF_FFFF):
        raise _invalid("revision out of range")
    return (
        MAGIC
        + bytes([len(object_type)])
        + object_type.encode("ascii")
        + _id_bytes(object_id)
        + revision.to_bytes(4, "big")
    )


def seal_small_object(
    key: bytes,
    plaintext: bytes,
    *,
    object_type: str,
    object_id: str | uuid.UUID,
    revision: int = 0,
    _nonce: bytes | None = None,
) -> bytes:
    """Seals a small object. ``revision`` is the annotation revision for annotation payloads and 0
    otherwise. ``_nonce`` is for test vectors only."""
    key = _require_bytes(key, KEY_BYTES, "key")
    aad = _small_aad(object_type, object_id, revision)
    if _nonce is None:
        nonce = os.urandom(SMALL_NONCE_BYTES)
    else:
        nonce = _require_bytes(_nonce, SMALL_NONCE_BYTES, "nonce")
    sealed = bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(bytes(plaintext), aad, nonce, key)
    return bytes([SMALL_OBJECT_VERSION]) + nonce + sealed


def open_small_object(
    key: bytes,
    sealed: bytes,
    *,
    object_type: str,
    object_id: str | uuid.UUID,
    revision: int = 0,
) -> bytes:
    key = _require_bytes(key, KEY_BYTES, "key")
    aad = _small_aad(object_type, object_id, revision)
    if len(sealed) < SMALL_OVERHEAD:
        raise _malformed("small object too short")
    if sealed[0] != SMALL_OBJECT_VERSION:
        raise _malformed(f"unsupported small-object version {sealed[0]}")
    nonce = bytes(sealed[1 : 1 + SMALL_NONCE_BYTES])
    try:
        return bindings.crypto_aead_xchacha20poly1305_ietf_decrypt(
            bytes(sealed[1 + SMALL_NONCE_BYTES :]), aad, nonce, key
        )
    except CryptoError:
        raise Ygg1Error("authentication-failed", "small object failed authentication") from None


# HPKE key sealing (§6).


def key_id(public_key: bytes) -> bytes:
    """Key ID of an X25519 public key: its SHA-256."""
    return _sha256(_require_bytes(public_key, PUBLIC_KEY_BYTES, "public key"))


def public_key_of(private_key: bytes) -> bytes:
    """X25519 public key of a private key."""
    raw = _require_bytes(private_key, KEY_BYTES, "private key")
    return X25519PrivateKey.from_private_bytes(raw).public_key().public_bytes_raw()


def hpke_info(recipient_public_key: bytes, *, purpose: str, subject_id: str, epoch: int) -> bytes:
    """The HPKE ``info`` binding a sealed key to its context and recipient (§6.1)."""
    if not isinstance(purpose, str) or not _LABEL.fullmatch(purpose):
        raise _invalid("bad purpose")
    if not _is_uint(epoch, MAX_EPOCH) or epoch < 1:
        raise _invalid("epoch out of range")
    return (
        MAGIC
        + bytes([len(purpose)])
        + purpose.encode("ascii")
        + _id_bytes(subject_id)
        + epoch.to_bytes(4, "big")
        + key_id(recipient_public_key)
    )


def seal_key(
    recipient_public_key: bytes, key: bytes, *, purpose: str, subject_id: str, epoch: int
) -> bytes:
    """HPKE-seals a 32-byte key to an X25519 public key, bound to its context: ``enc ‖ ct``."""
    key = _require_bytes(key, KEY_BYTES, "key")
    info = hpke_info(recipient_public_key, purpose=purpose, subject_id=subject_id, epoch=epoch)
    try:
        recipient = X25519PublicKey.from_public_bytes(bytes(recipient_public_key))
        return _SUITE.encrypt(key, recipient, info=info)
    except ValueError:
        raise _invalid("bad recipient public key") from None


def open_key(
    recipient_private_key: bytes, sealed: bytes, *, purpose: str, subject_id: str, epoch: int
) -> bytes:
    """Opens a key sealed by :func:`seal_key`; the context must match exactly."""
    info = hpke_info(
        public_key_of(recipient_private_key), purpose=purpose, subject_id=subject_id, epoch=epoch
    )
    if len(sealed) != SEALED_KEY_BYTES:
        raise _malformed("wrong sealed-key length")
    private = X25519PrivateKey.from_private_bytes(bytes(recipient_private_key))
    try:
        opened = _SUITE.decrypt(bytes(sealed), private, info=info)
    except (InvalidTag, ValueError):
        raise Ygg1Error("authentication-failed", "sealed key failed authentication") from None
    if len(opened) != KEY_BYTES:
        raise _malformed("sealed key is not 32 bytes")
    return opened
