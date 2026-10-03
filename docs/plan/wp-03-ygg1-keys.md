# WP-03 · YGG1 key management

- **Status:** done-with-followups
- **Phase:** 0 — Foundations
- **Depends on:** WP-02
- **Spec:** §2, §8 (key hierarchy 1–2, unlocking options A, B, D), §9 (invitations, safety code), §10 (signed registration); `docs/architecture.md` §4.2, §4.5, §4.6, §15 (deviations 2 and 3)

## Goal

Specify and implement identity keys, key bundles with unlock slots, project key epochs and the signed membership log. Later WPs then only call tested functions; they never design crypto.

## Scope

- **`specs/ygg1/README.md` part 2:**
  - **Identity keys.**
  - **Key bundle:** format and slot types (`passkey-prf`, `device`, `recovery`) with their KDF `info` strings.
  - **Project epochs:**
    - epoch records: fields, canonical byte encoding, signature, and compare-and-swap semantics (`previous` hash, `epoch = previous + 1`);
    - chain entries;
    - member wraps (HPKE to identity X25519);
    - epoch secret derivation.
  - **Signed records:** invitation, role change, removal, admin promotion/demotion, epoch record, manifest version, processor registration. For each: canonical encoding, signature, and verification rules.
  - **Admin set:** derivation rooted at the creator, TOFU pinning, and handling of a root or key change.
  - **Safety codes:** cover both parties' public keys, in a human-comparable format.
- **`packages/crypto` additions:**
  - `generateIdentity`;
  - `createKeyBundle`, `addSlot`, `removeSlot`, `unlockBundle`:
    - the recovery slot uses `@scure/bip39` (24 words, English);
    - the PRF slot takes PRF output bytes;
    - the device slot takes a caller-supplied non-extractable AES-GCM `CryptoKey`; creating and storing that key is WP-08's job.
  - `createProjectEpoch`, `rotateEpoch`, `wrapEpochKeyFor`, `openEpochChain`, `epochSecret`;
  - `signRecord`, `verifyRecord`, `deriveAdminSet`, `safetyCode`.
- **Python (`yggdrasil_processor.crypto`):**
  - verify epoch records and admin signatures against pinned admin keys;
  - open epoch wraps addressed to a processor (full-project access);
  - canonical-encoding parity with TS.
- **Vectors** in `specs/ygg1/vectors/keys-*.json`: bundles and slots, epoch chains, signed records, safety codes. Verified in both languages wherever both implement the operation.

## Out of scope

- Server storage of bundles, records and wraps (WP-05, WP-09, WP-10).
- UI ceremonies and WebAuthn calls (WP-08, WP-14).

## Design notes

- **Signed records** use a domain-separated, length-prefixed binary encoding (`"YGG1-REC" ‖ type ‖ field…`). Avoid JSON canonicalisation. The server stores the exact signed bytes.
- **Slot key derivation:**
  - recovery: 24 words → 256-bit entropy → HKDF → slot key;
  - PRF: HKDF(PRF output, salt = credential ID);
  - device: an AES-GCM-256 non-extractable key wraps the bundle key.
- **Epoch secret:** `S_e` is derived from `sk_e` with HKDF. Object keys come from `S_e` and the object ID (WP-02).
- **Auto-wrap policy** (enforced by clients in WP-14):
  - a client wraps automatically only for an admin-signed invitation whose invitee key it has never seen;
  - any key change for a known member needs explicit confirmation with safety codes.

## Acceptance

- Unit tests for every function. Negative cases include:
  - a non-admin signer, a wrong signature, a forked or replayed epoch;
  - a wrong slot key, a bad mnemonic checksum;
  - a tampered chain entry.
- Vectors pass in TS and, for the verification functions, in Python.
- `make check` is green.

## Handoff notes

**What exists**

- **`specs/ygg1/README.md` part 2** (§10–§16), plus additions to part 1: HKDF, Ed25519, AES-GCM and BIP39 in the primitive table; small-object types `key-bundle` and `key-slot-*`; HPKE purposes `epoch-key` and `epoch-chain`; a fourth error code, `rejected`, for well-formed and authentic input that breaks a log rule.
  - **Identity** (§10): X25519 + Ed25519, identity secret = X25519 private key ‖ Ed25519 seed (64 bytes).
  - **Bundle** (§11): the identity secret as a `key-bundle` small object (object ID = user ID) under a random bundle key. Slots wrap the bundle key: `recovery` (BIP39 entropy → HKDF with the slot ID), `passkey-prf` (HKDF of the PRF output, salt = credential ID, PRF input `"YGG1 passkey-prf"`), `device` (AES-256-GCM, `u8(1) ‖ iv ‖ ct`, 61 bytes).
  - **Epochs** (§12): `S_e = HKDF(sk_e, info = "YGG1 epoch-secret" ‖ projectId ‖ u32be(e))`; wraps and chain entries are 80-byte HPKE seals with subject = project ID. Every opened key is checked against `pk_e` from the log.
  - **Signed records** (§13): `"YGG1-REC" ‖ u8(1) ‖ type ‖ projectId ‖ u32be(seq) ‖ previous ‖ signer ‖ (u16be len ‖ value)*`, Ed25519 over the record bytes. Types: `genesis`, `invitation`, `member-key`, `role-change`, `removal`, `epoch`, `manifest`, `processor`.
  - **Log** (§14): **one hash-chained log per project**; replay rules derive members, the admin set, invitations, processors, epochs and the manifest version; root and head pinning; key-change and auto-wrap policy; limits.
  - **Safety codes** (§15): six groups of five digits from SHA-256 of both identities, order-independent.
- **`packages/crypto`** new modules: `identity.ts`, `bundle.ts`, `epoch.ts`, `record.ts`, `log.ts`; `bytes.ts` gained `hkdf`, `equalBytes`, `u16be`.
  - Public API (`src/index.ts`): `generateIdentity`, `safetyCode`; `createKeyBundle`, `addSlot`, `removeSlot`, `unlockBundle`, `generateRecoveryCode`, `PRF_INPUT`; `createProjectEpoch`, `rotateEpoch`, `wrapEpochKeyFor`, `openEpochChain`, `epochSecret`; `encodeRecord`, `decodeRecord`, `signRecord`, `verifyRecord`, `recordHash`; `replayLog`, `adminSet`, `verifyEpochRecord`.
  - Test-only internals stay out of `index.ts`: `wrapSlot`, `slotKey`, `sealBundle` (`bundle.ts`), `sealChainEntry` (`epoch.ts`), `identityFromSecret` (`identity.ts`). The fixed-nonce and fixed-ephemeral parameters exist for vectors only.
  - New dependency `@scure/bip39` 2.4.0 (catalog).
- **`yggdrasil_processor.crypto`** (Python): `EpochKey`, `ChainEntry`, `EpochWrap`, `epoch_secret`, `open_epoch_chain`; `Record` (fields keyed by the spec's names), `encode_record`, `decode_record`, `record_hash`, `verify_record`; `LogState` (with `admins()`), `Member`, `Invitation`, `ProcessorEntry`, `EpochEntry`, `replay_log`, `verify_epoch_record`. No bundles or safety codes: processors do not need them.
- **Vectors:** `specs/ygg1/vectors/keys-{bundles,epochs,log,safety-codes}.json`, from `packages/crypto/scripts/gen-key-vectors.ts`. The generator asserts that every log negative fails with its stated code before writing it. The log covers all 8 record types in 18 records, including a promotion, an invitation revocation, a key change after which the admin signs with the new key, the creator's demotion and three epochs; 30 log negatives.
- **Tests:** Vitest `tests/keys.test.ts` (100: all four vector files, plus API round trips and argument errors); pytest `tests/test_crypto_keys.py` (74: epoch and log vectors, codec parity, all-or-nothing incremental replay). The SDK still passes on Python 3.10.

**Commands**

- `pnpm --filter @yggdrasil/crypto gen` (part of `make gen`) now also runs `scripts/gen-key-vectors.ts`. No new `make` targets.

**Decisions and deviations from the WP text**

- **One log for every signed record.** Each record carries `seq` and `previous`, so replay, forks and reordering are caught for every type, not only epochs. The epoch compare-and-swap is the log's compare-and-swap; `epoch = previous + 1` is a replay rule. `docs/architecture.md` §4.5 records this.
- **Two record types beyond the WP list:**
  - `genesis` roots the admin set at the creator.
  - `member-key` binds a user's keys to the project. Invitations are signed before the invitee has keys, so the binding is a separate record. Key changes are `member-key` records without an invitation ID. Admin wraps therefore only ever target keys the log names.
- **Promotion and demotion** are `role-change` records to or from `admin`; `removal` also revokes pending invitations and deactivates processors. Only `admin` is interpreted; flags and site scope are server-only and unsigned.
- **`deriveAdminSet` is `replayLog` + `adminSet(state)`**: replay yields the whole trust state (epochs, processors, manifest version), which every consumer needs together.
- **Processor registration ID** is generated by the admin's client and carried in the `processor` record; the server adopts it as the processor `id`. `specs/processor/api-v1.md` now says so.
- **Manifest and descriptor hashes** are over the exact bytes the server stores and serves.

**Follow-ups**

- **WP-05:** store per user the public identity, the bundle bytes and per slot `(kind, id, wrapped, credentialId?)`. These are account data, not project data, but they are new plaintext columns: confirm they fit spec §4 or note them there.
- **WP-08:** the worker holds the `Identity` and bundle key; create the device key with `extractable: false` (the API refuses extractable keys); evaluate PRF with `PRF_INPUT`; cache `LogState` encrypted. `LogState` uses `Map` and `Uint8Array`, which structured clone handles.
- **WP-09/WP-10:** one `signed_log` table per project: `(seq, type, record bytes, signature, signer)`; append only if `seq = head + 1` and `previous = hash(head)` (the server can decode with the same rules and check signatures against the replayed admin set); store the manifest bytes exactly (no JSONB re-serialisation) so the `manifest` hash verifies. Removal of a member must be followed by an `epoch` record; the log does not force it. Epoch rotation stores the record, the chain entry and all wraps in one transaction.
- **WP-14:** implement the auto-wrap and key-change policy of §14.3 (remember seen keys across projects); show safety codes; alert on root change, fork or key change; wrap new epochs to `state.members` and the active full-project `state.processors`.
- **WP-29/WP-30:** the processor replays `GET …/log` from seq 1 with TOFU on the root, checks its own `processor` record, and calls `verify_epoch_record` on the context's epoch record before sealing to `pk_e`; full-project access opens `context.wrap` with `open_epoch_chain(project, x25519_private, EpochWrap(...), state.epochs)`.
- **G1:** freeze the record encoding and the HPKE purposes with specs v1.

**Gotchas**

- **`@scure/bip39`** splits mnemonics on single spaces only; `recoveryEntropy` normalises case and whitespace before calling it.
- **WebCrypto HKDF** with an empty salt equals pyca's `salt=None` (RFC 5869 pads the HMAC key with zeros either way).
- **Ed25519** uses libsodium on both sides (libsodium-wrappers, PyNaCl `VerifyKey`), so strictness matches. Signatures are deterministic, so log vectors are byte-exact.
- **Ruff** forbids `assert` in the SDK (S101); narrow types with `isinstance` and raise.
- **GitGuardian PR check:** the GitHub App does not read `.gitguardian.yaml`; it flagged 9 test keys in `keys-epochs.json` and `keys-bundles.json` as generic high-entropy secrets. Exclude `specs/ygg1/vectors/**` in the GitGuardian dashboard (Filepath exclusions) or mark those incidents as test credentials there.
- **zsh:** `echo =====` fails (`=word` expands to a command path); quote it.
