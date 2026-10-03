# WP-03 · YGG1 key management

- **Status:** todo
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

_To be written by the session that executes this WP._
