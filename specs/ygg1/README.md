# YGG1 encryption format

Status: draft, frozen at gate G1. Part 1 (this text, WP-02) covers data encryption: object keys, the asset container, small objects and HPKE key sealing. Part 2 (WP-03) adds identity keys, key bundles, epochs, the wrap chain and signed records.

Reference implementations: `packages/crypto` (TypeScript) and `yggdrasil_processor.crypto` in `sdk/python-processor` (Python). Test vectors: [`vectors/`](vectors), described in §9.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. Conventions and primitives

- `‖` is byte concatenation. `u8`, `u32be` and `u64be` are unsigned integers of 1, 4 and 8 bytes, big-endian.
- `"text"` is the ASCII encoding of `text`, without a terminator.
- **Object IDs** are UUIDv7 (RFC 9562). In this format an ID is its 16 bytes in network order. Implementations MUST reject IDs that are not version 7 with the RFC 9562 variant.
- **Epochs** are integers from 1 to 2³²−1 (common/v1 `Epoch` sets the minimum; G1 adds the maximum).

| Name | Primitive | Source |
| --- | --- | --- |
| AEAD | XChaCha20-Poly1305 (`crypto_aead_xchacha20poly1305_ietf`): 32-byte key, 24-byte nonce, 16-byte tag | libsodium |
| `H` | SHA-256 | WebCrypto (TS), pyca `cryptography` (Python) |
| `PRF` | keyed BLAKE2b with a 32-byte output (`crypto_generichash`) | libsodium |
| HPKE | RFC 9180, §6 | `@hpke/*` (TS), pyca `cryptography` (Python) |

Nothing else is used. Random bytes come from the platform CSPRNG (`randombytes_buf`, `crypto.getRandomValues`, `os.urandom`).

## 2. Object keys

Every encrypted object has its own 256-bit **object key**. The key protects the object's container (§3) and its small objects (§4), for example an asset's bytes and its `enc_meta`. Each object row records the epoch and the key mode under which its key is obtained:

| Key mode | Code | Written by | Key |
| --- | --- | --- | --- |
| `derived` | 1 | members | `K = PRF(key = S_e, msg = "YGG1 object-key" ‖ objectId)`, §2.1 |
| `sealed` | 2 | processors | 32 random bytes, HPKE-sealed to the epoch public key `pk_e` with purpose `object-key` (§6) |

### 2.1 Derivation

`S_e` is the 32-byte secret of epoch `e` (derived from `sk_e`, part 2). The object key is

```
K = BLAKE2b(outlen = 32, key = S_e, message = "YGG1 object-key" ‖ objectId)
```

The message is 15 + 16 = 31 bytes. Because `S_e` differs per epoch, a key derived for one epoch never opens an object of another.

### 2.2 Sealed keys

A processor draws `K` at random and seals it with HPKE to `pk_e` (§6, purpose `object-key`, subject the object ID, epoch `e`). The sealed key is stored in Postgres next to the object, never inside a blob, so it can be re-sealed or deleted without touching object storage.

## 3. Asset container

An asset is split into chunks of `C = 65536` plaintext bytes, each sealed with the AEAD. The container is the header followed by the sealed chunks, with nothing in between and nothing after.

### 3.1 Header

The header is exactly 37 bytes:

| Offset | Size | Field | Value |
| --- | --- | --- | --- |
| 0 | 4 | magic | `"YGG1"` (`59 47 47 31`) |
| 4 | 1 | version | `u8` 1 |
| 5 | 1 | key mode | `u8` 1 (`derived`) or 2 (`sealed`) |
| 6 | 4 | epoch | `u32be`, 1 to 2³²−1 |
| 10 | 4 | chunk size `C` | `u32be` 65536 |
| 14 | 8 | plaintext length `L` | `u64be`, 0 to 2⁵³−1 |
| 22 | 15 | nonce prefix `P` | random, drawn once per asset |

`hh = H(header)` is the SHA-256 of the 37 header bytes. A reader MUST reject a header whose magic, version, key mode, epoch, chunk size or plaintext length is outside these values. Version 1 fixes `C` at 65536; the field is recorded so a reader can compute offsets from the header alone.

The asset ID is not in the header: it comes from the asset row and is bound through the AAD.

### 3.2 Chunks

- **Count:** `n = max(1, ⌈L / C⌉)`. An empty plaintext is a single empty final chunk. When `L` is a non-zero multiple of `C`, the last chunk is full; there is no extra empty chunk.
- **Plaintext of chunk `i`:** bytes `[i·C, min((i+1)·C, L))`, so every chunk is `C` bytes except the last, which holds `L − (n−1)·C` bytes.
- **Last flag:** `last_i = 1` if `i = n − 1`, else 0.
- **Nonce:** `N_i = P ‖ u64be(i) ‖ u8(last_i)` (15 + 8 + 1 = 24 bytes).
- **AAD:** `A_i = "YGG1" ‖ hh ‖ assetId ‖ u64be(i) ‖ u8(last_i)` (4 + 32 + 16 + 8 + 1 = 61 bytes).
- **Sealed chunk:** `c_i = AEAD.encrypt(K, N_i, A_i, plaintext_i)`, which is `|plaintext_i| + 16` bytes (ciphertext ‖ tag).

The AAD binds every chunk to the exact header, the asset and its position. Changing any header field, reordering or swapping chunks (within or across assets), dropping the tail or moving the last flag all make authentication fail or the length checks below fail.

### 3.3 Offsets and range reads

With `T = 16` and header length `h = 37`:

- chunk `i` starts at byte `h + i·(C + T)` of the container and is `|plaintext_i| + T` bytes long;
- the container is exactly `h + L + n·T` bytes;
- the plaintext range `[a, b)` with `0 ≤ a < b ≤ L` lies in chunks `⌊a / C⌋` to `⌊(b − 1) / C⌋`, and byte `x` of the plaintext is byte `x mod C` of chunk `⌊x / C⌋`.

A viewer fetches the header (bytes 0–36) once, then only the chunks it needs, with HTTP Range requests. It decrypts each chunk on its own (§3.4). Every released chunk is authentic, belongs to this asset and sits at the stated position; a truncated container is detected because the header fixes `L` and the reader computes `last_i` from it.

### 3.4 Decryption

To decrypt chunk `i` of a container with key `K` and asset ID `id`, a reader MUST:

1. parse and check the header (§3.1);
2. reject `i ≥ n`, and reject a sealed chunk whose length is not `|plaintext_i| + 16`;
3. compute `N_i` and `A_i` from the header, `id`, `i` and `last_i`, and open `c_i`.

To decrypt a whole container, a reader MUST check the header, then check that the container is exactly `h + L + n·T` bytes (this rejects truncation and trailing bytes), then open every chunk in order. It MUST return either all `L` bytes or an error.

### 3.5 Encryption

A writer MUST know `L` before it emits the header. It draws `P` at random, emits the header, then seals and emits chunks as the plaintext arrives; it never needs to hold more than one chunk. It MUST fail if the plaintext it receives is not exactly `L` bytes. A writer MUST NOT reuse `P` with the same key, and MUST NOT encrypt two different plaintexts under the same asset ID.

## 4. Small objects

Entity metadata (`enc_meta`), annotation payloads, encrypted manifest text, audit reasons and similar short values are **small objects**: one AEAD message under the object key.

```
smallObject = u8(1) ‖ nonce ‖ AEAD.encrypt(K, nonce, A, plaintext)
A = "YGG1" ‖ u8(len(type)) ‖ type ‖ objectId ‖ u32be(revision)
```

- `nonce` is 24 random bytes, drawn for every encryption.
- The leading byte is the small-object version, 1. A reader MUST reject any other value and any input shorter than 41 bytes (1 + 24 + 16).
- `type` names what the object holds (table below), 1 to 32 bytes of `[a-z0-9-]`. Since `A` is then 25 to 57 bytes, it never equals a 61-byte chunk AAD.
- `revision` is the annotation revision for annotation payloads and 0 for every other type.

| `type` | Holds | Object ID |
| --- | --- | --- |
| `entity-meta` | `enc_meta` of a patient, study, series or asset | the row's ID |
| `annotation-payload` | an annotation revision's payload (`urn:ygg:schema:annotation:payload:1`) | the annotation ID; `revision` from the envelope |
| `manifest-text` | an encrypted manifest `Name` or `Text` field (specs/README.md) | the field's `id` |
| `audit-reason` | the free-text reason of an audit event | the event ID |

Later work packages add types to this table; a type string MUST NOT be reused for another meaning.

## 5. Errors and versioning

- Every failure is fatal. An implementation MUST NOT release any plaintext from a container or small object that fails a check, except chunks that were verified individually during a range read (§3.3).
- Implementations report failures with these codes, which the test vectors use:

  | Code | Meaning |
  | --- | --- |
  | `invalid-argument` | The caller passed a bad value: wrong key length, malformed or non-v7 ID, epoch or revision out of range, plaintext not matching the declared length |
  | `malformed` | The input violates the format: bad magic, version, key mode, epoch, chunk size or length field; wrong container, chunk or sealed-key length; chunk index out of range; unknown small-object version |
  | `authentication-failed` | An AEAD tag or HPKE open failed: wrong key, wrong ID, type, revision, epoch or purpose, or tampered bytes |

- Checks run in the order given in §3.4, so `malformed` takes precedence over `authentication-failed`.
- **Versioning.** The container and small objects carry a version byte. A change to their layout or primitives gets a new version, and readers reject versions they do not know. HPKE wire formats carry no version: a new layout uses new `purpose` strings.

## 6. HPKE

Key sealing uses RFC 9180 with:

- **Suite:** DHKEM(X25519, HKDF-SHA256) (`kem_id` 0x0020), HKDF-SHA256 (`kdf_id` 0x0001), ChaCha20-Poly1305 (`aead_id` 0x0003);
- **Mode:** base (`mode_base`), single-shot `Seal`/`Open` (sequence number 0);
- **AAD:** empty. Context is bound through `info`, because pyca's HPKE has no `aad` parameter.
- **Wire format:** `enc ‖ ct`, where `enc` is the 32-byte ephemeral public key. A sealed 32-byte key is therefore 32 + 32 + 16 = 80 bytes; a reader MUST reject other lengths and any opened key that is not 32 bytes.

### 6.1 `info`

```
info = "YGG1" ‖ u8(len(purpose)) ‖ purpose ‖ subjectId ‖ u32be(epoch) ‖ H(pkR)
```

- `purpose`: 1 to 32 bytes of `[a-z0-9-]`, from the table below;
- `subjectId`: the 16-byte ID of what the sealed key belongs to;
- `epoch`: the epoch the sealed key belongs to;
- `H(pkR)`: SHA-256 of the recipient's raw 32-byte X25519 public key, its **key ID**. The opener computes it from its own key pair.

`info` is 57 to 89 bytes, within the 128-byte limit of `@hpke/core`. Part 2 MUST keep new purposes within 32 bytes.

| `purpose` | Plaintext | Recipient | Subject | Epoch |
| --- | --- | --- | --- | --- |
| `object-key` | an object key in mode `sealed` (§2.2) | epoch public key `pk_e` | the object ID | `e` |
| `object-key-grant` | an object key, re-sealed for one processor job (per-job access, spec §10) | the processor's X25519 key | the object ID | the object's epoch |

Part 2 adds the purposes for epoch-key wraps and the wrap chain.

## 7. Object IDs

Clients and processors generate the IDs of the objects they encrypt, because the IDs are bound into the ciphertext. They MUST be UUIDv7 (RFC 9562 §5.7): a 48-bit Unix millisecond timestamp, version 7, 74 random bits and variant `10`. The server validates their format and uniqueness. Both reference implementations include a generator that does not depend on a standard-library UUIDv7.

## 8. Security notes

- One key per object. The derivation input contains the object ID, so two objects never share a derived key; sealed keys are random.
- Within one object, the chunk nonces are unique by construction (index and flag) and small-object nonces are random 24-byte values, so a nonce never repeats under one key in practice.
- Small-object AADs and chunk AADs have different lengths, so a small object can never be presented as a chunk or the reverse.
- The header hash, asset ID, index and last flag in every chunk AAD give the STREAM guarantees: no reordering, no swapping between assets, no truncation, no extension.
- The server learns sizes (`L`, small-object lengths), epochs and key modes (spec §4, architecture §16).

## 9. Test vectors

Vectors live in [`vectors/`](vectors) as JSON with lowercase hex byte strings. They are generated deterministically by `packages/crypto/scripts/gen-vectors.ts` (`make gen`; CI fails on drift) and verified by both reference implementations.

- **`object-keys.json`:** `epochSecret`, `objectId` and the derived `key`.
- **`assets.json`:**
  - `positive[]`: `name`, `epochSecret`, `epoch`, `keyMode`, `assetId`, `key` (derived from the first two), `noncePrefix`, `plaintextLength`, `plaintextSha256` and `container`. The plaintext is the pattern `byte[k] = k mod 251`.
  - `negative[]`: `name`, `base` (a positive vector), `mutations` applied in order to the base container, optional `assetId` or `key` overrides, and the expected `error` code (§5). Mutations are `{ "op": "truncate", "length" }`, `{ "op": "swapChunks", "a", "b" }` (swap two chunks of equal length) and `{ "op": "splice", "offset", "deleteCount", "insert" }`.
- **`small-objects.json`:** `positive[]` with `key`, `type`, `objectId`, `revision`, `nonce`, `plaintext` and `sealed`; `negative[]` with a `base`, `mutations` (`splice`, `truncate`), optional `key`, `type`, `objectId` or `revision` overrides, and the expected `error`.
- **`hpke.json`:** `positive[]` with the recipient key pair, `ephemeralIkm` (input to the RFC 9180 `DeriveKeyPair` for the ephemeral key; only senders that accept a fixed ephemeral key can reproduce `sealed`), `purpose`, `subjectId`, `epoch`, the resulting `info`, `key` and `sealed`; `negative[]` with overrides and the expected `error`.
- **`rfc9180.json`:** the RFC 9180 test vector for this suite in base mode (from the CFRG repository), trimmed to the key pairs, the first encryptions and the exports.
