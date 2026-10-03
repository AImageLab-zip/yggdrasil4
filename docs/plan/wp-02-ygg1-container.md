# WP-02 · YGG1 container and sealing

- **Status:** done-with-followups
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

**What exists**

- **`specs/ygg1/README.md` part 1:** primitives, object keys (`derived`: keyed BLAKE2b of `"YGG1 object-key" ‖ objectId` under `S_e`; `sealed`: random key HPKE-sealed with purpose `object-key`), the 37-byte asset header and chunk layout with offset arithmetic, small objects (`u8(1) ‖ nonce ‖ ct`, AAD `"YGG1" ‖ len ‖ type ‖ id ‖ u32be revision`, a registry of `type` strings), HPKE (`info = "YGG1" ‖ len ‖ purpose ‖ subjectId ‖ u32be epoch ‖ SHA-256(pkR)`, a registry of purposes), the three error codes (`invalid-argument`, `malformed`, `authentication-failed`) with their precedence, versioning, and the vector formats.
- **`packages/crypto`** (`@yggdrasil/crypto`, exported from `src/index.ts`):
  - `ready()` must be awaited once; the sync functions throw otherwise.
  - Assets: `encryptAsset(params, source)` (async generator: header, then sealed chunks; holds one chunk), `parseAssetHeader` (async: SHA-256 via WebCrypto), `chunkSpan`, `chunksForRange`, `decryptChunk` (sync), `decryptAsset`.
  - `sealSmallObject`/`openSmallObject(key, bytes, { type, objectId, revision? })`, `sealKey`/`openKey` (async), `keyId`, `publicKeyOf`, `deriveObjectKey`, `randomObjectKey`, `uuidv7`, `isUuidv7`, `Ygg1Error` (`code`).
  - Test-only internals stay out of `index.ts`: `encryptAssetWithPrefix`, `sealChunk`, `buildHeader` (`asset.ts`), `sealSmallObjectWithNonce` (`small.ts`), `sealKeyWithEphemeral`, `hpkeInfo`, `suite` (`hpke.ts`).
  - `scripts/gen-vectors.ts` writes the vectors; `scripts/interop.ts` is the TS half of the live cross-check.
- **`sdk/python-processor`** (distribution `yggdrasil-processor`, package `yggdrasil_processor`, Python ≥3.10): `yggdrasil_processor.crypto` mirrors the TS API in snake_case (`encrypt_asset(..., source=...)` is a generator, `AssetHeader` has `chunk_span`, `chunks_for_range`, `container_length`; keyword-only contexts; `uuid7()` without stdlib `uuid.uuid7`). Inputs accept `bytes | bytearray | memoryview`.
- **Vectors** in `specs/ygg1/vectors/`: `object-keys.json`, `assets.json` (sizes 0, 1, 65535, 65536, 65537, 196613 plus a `sealed`-mode asset; 22 negatives), `small-objects.json` (4 positives, 9 negatives), `hpke.json` (2 positives, 7 negatives), `rfc9180.json` (CFRG vector for the suite, trimmed).
- **Tests:**
  - Vitest (75): all vectors both ways (decrypt and byte-exact re-encrypt, HPKE seal with the fixed ephemeral key), RFC 9180 (DeriveKeyPair, single-shot, sequence numbers 0–2, exports), 200 MiB streamed from a generator with a peak footprint of about 17 MiB (bound 48 MiB, checked under `--expose-gc`) plus a middle-chunk range read, and API edge cases.
  - pytest (84): the same vectors (HPKE open only), RFC 9180 key pairs and the first encryption, 200 MiB under `tracemalloc` (bound 16 MiB), edge cases, and `test_crypto_interop.py`, which runs `node packages/crypto/scripts/interop.ts` both ways.
- **CI:** new workflow `sdk` (`.github/workflows/ci-sdk.yml`): SDK tests on Python 3.10–3.14 and an `interop` job with Node and uv (`YGG_REQUIRE_INTEROP=1`). `web` runs Vitest and the vector drift check through `make gen`; `api` runs the SDK tests on 3.14.

**Commands**

- `make gen` now also runs `pnpm --filter @yggdrasil/crypto gen` (vectors are deterministic).
- `pnpm --filter @yggdrasil/crypto test`, `uv run pytest sdk/python-processor/tests`.
- One Python version: `uv run --isolated --no-project --python 3.10 --with ./sdk/python-processor --with pytest pytest sdk/python-processor/tests`.

**Decisions within the architecture**

- **Object-key KDF** is keyed BLAKE2b (libsodium `crypto_generichash`, as architecture §4.1 lists), not HKDF: synchronous and fast for bulk index decryption. HKDF is left for WP-03.
- **One key per object** covers the object's container and its small objects (an asset's bytes and its `enc_meta` share the asset key, as `lease-v1` already implies). Chunk AADs are 61 bytes and small-object AADs 25–57, so they never collide.
- **Chunk size** is fixed at 65536 in version 1; readers reject other values (so the "altered chunk size" vector is `malformed`).
- **Epoch** is a `u32be` everywhere; plaintext length is capped at 2^53−1 so JS numbers stay exact.
- **`@hpke/dhkem-x25519`** (noble) is used rather than the WebCrypto X25519 KEM in `@hpke/core`, as the architecture names it; it works where WebCrypto lacks X25519.
- **`@types/libsodium-wrappers` is not used:** `libsodium-wrappers` 0.8 ships its own types and the `@types` package is deprecated.

**Follow-ups**

- **G1:** add `"maximum": 4294967295` to `common/v1` `Epoch` (YGG1 encodes epochs as `u32be`).
- **WP-03:** derive `S_e` from `sk_e`; add purposes for epoch-key wraps and the wrap chain to §6.1 (≤32 bytes, so `info` stays ≤128 bytes for `@hpke/core`); write part 2 of the README.
- **WP-29/WP-30:** job parameters are HPKE-sealed payloads that are not 32-byte keys, and job log lines/error details are small objects: add their purpose and small-object `type` (with the object ID they bind) to the registries. The SDK may want a streaming decrypt-to-file for large assets; `decrypt_asset` holds the whole asset in memory.
- **WP-08/WP-19/WP-21:** await `ready()` in the crypto worker; viewers fetch bytes 0–36, then `chunkSpan` ranges; the upload slot size is `containerLength` (`37 + L + 16·n`).

**Gotchas**

- **Ruff** must not target 3.14 for the SDK: with `py314` it rewrites `except (A, B):` to the 3.14-only `except A, B:`. `sdk/python-processor/pyproject.toml` sets `target-version = "py310"` and `extend`s the root config.
- **pyca HPKE** has no fixed-ephemeral API and no public AAD parameter, so Python cannot reproduce the seal vectors; the RFC test opens through the private `_decrypt_with_aad`.
- **`@hpke/core` 1.9:** single-shot `seal` returns `{ enc, ct }`; `ekm` (raw IKM) fixes the ephemeral key for vectors.
- **Node `Buffer.slice`** is a view, not a copy; `crypto.getRandomValues` refuses more than 65536 bytes.
- **Vitest 5** takes `execArgv` at the top level of `test` (used for `--expose-gc`).
- **Biome** ignores `specs/ygg1/vectors` (generated, about 800 KB).
