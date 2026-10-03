"""RFC 9180 test vector for the YGG1 HPKE suite, base mode.

pyca's public API is single-shot with empty AAD and a random ephemeral key, so this checks the
key pairs and opens the first encryption (sequence 0) through the private AAD entry point.
"""

from __future__ import annotations

from cryptography.hazmat.bindings._rust import openssl as rust_openssl
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from ygg1_vectors import load

from yggdrasil_processor import crypto

V = load("rfc9180.json")["vector"]


def test_suite_identifiers() -> None:
    assert (V["mode"], V["kem_id"], V["kdf_id"], V["aead_id"]) == (0, 0x20, 0x01, 0x03)


def test_key_pairs() -> None:
    assert crypto.public_key_of(bytes.fromhex(V["skRm"])).hex() == V["pkRm"]
    assert crypto.public_key_of(bytes.fromhex(V["skEm"])).hex() == V["pkEm"]
    assert V["enc"] == V["pkEm"]


def test_open_first_encryption() -> None:
    first = V["encryptions"][0]
    private_key = X25519PrivateKey.from_private_bytes(bytes.fromhex(V["skRm"]))
    plaintext = rust_openssl.hpke._decrypt_with_aad(
        crypto._SUITE,
        bytes.fromhex(V["enc"] + first["ct"]),
        private_key,
        info=bytes.fromhex(V["info"]),
        aad=bytes.fromhex(first["aad"]),
    )
    assert plaintext.hex() == first["pt"]
