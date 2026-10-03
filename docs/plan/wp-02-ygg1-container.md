# WP-02 · YGG1 container and sealing

- **Status:** todo
- **Phase:** 0 — Foundations
- **Depends on:** WP-00
- **Spec:** §3, §5 (64 KiB chunks, range reads), §8 (key hierarchy items 3–4, primitives, test vectors); `docs/architecture.md` §4.1–§4.4

## Goal

Specify and implement the YGG1 data-encryption layer once in TypeScript (`packages/crypto`) and once in Python (`sdk/python-processor`). Shared test vectors prove the two interoperate.

## Scope

- **`specs/ygg1/README.md` part 1** (RFC style, MUST/SHOULD):
  - terminology and primitives;
  - object key modes (`derived`, `sealed`);
  - asset container: header fields and encoding, header hash, chunk layout, nonce and AAD construction, last-chunk rules, offset arithmetic for range reads;
  - small-object encryption;
  - HPKE usage: suite, `info` strings, wire format `enc ‖ ct`;
  - per-object key derivation from the epoch secret;
  - error handling (every failure is fatal; no partial plaintext) and versioning.
- **`packages/crypto`** (TS; pure, usable in Web Workers, Node and Deno):
  - libsodium initialisation;
  - a streaming asset encryptor (yields chunks; never buffers the whole input), `decryptChunk(header, index, bytes)` for range reads, and a whole-asset decryptor;
  - small-object `seal`/`open`;
  - HPKE `sealKey`/`openKey`;
  - `deriveObjectKey(epochSecret, objectId)`;
  - a UUIDv7 helper for object IDs.
- **`sdk/python-processor`:** a new uv workspace member, distribution `yggdrasil-processor`, package `yggdrasil_processor`, `requires-python >= 3.10`.
  - Module `crypto` with the same operations, using PyNaCl and pyca `cryptography` ≥47.
  - Add the package to ruff `src`, mypy `files` and pytest `testpaths`.
- **Test vectors** in `specs/ygg1/vectors/*.json`:
  - assets of 0, 1, 65535, 65536, 65537 and 3×65536+5 bytes;
  - small objects;
  - object-key derivation;
  - HPKE (open vectors; seal vectors too if both libraries allow a fixed ephemeral key).
  - **Negative vectors:** truncated stream, swapped chunks, flipped last flag, appended chunk, altered header (plaintext length, chunk size), wrong asset ID, wrong epoch.
- **RFC 9180 test vectors** for the chosen suite, in both languages.
- **Cross-checks:** vectors generated in TS are verified in Python. Python encrypts fresh assets and small objects that TS decrypts, and the reverse, in a test.

## Out of scope

- Identity keys, key bundles, epochs, chains, signatures (WP-03).
- Worker integration (WP-08).
- Fetching from S3 (WP-19).

## Design notes

These are fixed in `docs/architecture.md` §4:
- **Chunks:** 64 KiB plaintext; size recorded in the header.
- **Nonce** = 15-byte random prefix ‖ u64be index ‖ u8 last flag.
- **AAD** = `"YGG1"` ‖ SHA-256(header) ‖ asset UUID (16 bytes) ‖ u64be index ‖ u8 last flag.
- **Edge cases:** empty plaintext is one empty final chunk; exact multiples of 64 KiB end with a full final chunk; trailing bytes are an error; the plaintext length in the header must match.
- **HPKE:** DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / ChaCha20-Poly1305, base mode.
  - Context is bound through `info`: domain ‖ purpose ‖ object UUID ‖ epoch ‖ recipient key ID.
  - pyca has no `aad`, so `aad` stays empty.
- **Libraries:** libsodium supplies the AEADs and BLAKE2b; WebCrypto (TS) and pyca (Python) supply HKDF and SHA-256. Nothing is hand-rolled.
- **Libraries in TS:** `libsodium-wrappers` (or `-sumo` if a needed function is missing) and `@hpke/core` + `@hpke/dhkem-x25519` + `@hpke/chacha20poly1305`. Read their installed type definitions.

## Acceptance

- All vectors, including the negative ones, pass in Vitest and pytest. RFC 9180 vectors pass in both languages.
- A test encrypts at least 200 MB from a generator with bounded memory and decrypts a middle chunk by range.
- `make check` is green, and CI runs the SDK tests.

## Handoff notes

_To be written by the session that executes this WP._
