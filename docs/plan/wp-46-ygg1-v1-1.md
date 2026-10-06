# WP-46 · YGG1 v1.1: context binding, grant binding, output signatures; vectors

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-B)
- **Depends on:** WP-43 (adds the additive §11.5 bundle-update signature to the same release)
- **Spec:** §4, §6, §8, §10; `specs/ygg1/README.md` (all of part 1, §12–§14); `specs/README.md` (versions, changelog); `docs/architecture.md` §3, §4; `docs/security/test-vectors.md`
- **Findings:** the format side of M2 and H2 (and the decision on L23) of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

Specify YGG1 v1.1 and implement it in both reference libraries with vectors, so that the operator can no longer forge, move or roll back encrypted content, and a processor's grants and outputs are bound to the real project. This WP changes the format and the libraries only; the apps adopt it in WP-47 to WP-49.

## Inputs from earlier WPs

- **M2 (medium).** Ciphertexts are not bound to their context:
  - `apps/web/src/crypto/service.ts:465-477` (`objectKey`) and `apps/web/src/crypto/data.ts` (`openRows`, `openPayloads`) accept key mode `sealed` and a sealed key from any server row, for any kind. Sealing a random key to the public `pk_e` (HPKE base mode) lets the operator inject or replace patients, studies, series, assets, annotation bodies, "processor proposals" and job log lines, which all authenticate. The existing test `apps/web/src/crypto/data.test.ts:62-109` seals a `patient` row with only `project.epoch.publicKey`, and `openRows` returns it as valid.
  - The small-object AAD (YGG1 §4) binds type, ID and revision only; `entity-meta-v1` and `annotation/payload-v1` carry no parent, target, task or version, so the operator can re-parent a series or study, re-target an annotation, or replay an older `enc_meta` (revision 0) of the same row and epoch.
- **H2 (high), format side.** `object-key-grant` `info` (YGG1 §6.1) binds purpose, subject, epoch and recipient key, but not the project or its log: a real member's grant opens for a processor that pinned a forged log (the review's PoC with the SDK's real code: "real grant opens under forged context: True"). Processor-written objects are unauthenticated: the server can open what a processor seals to a forged `pk_e` and re-seal it to the real one.
- **L23.** Every processor token and every member receives every invitee's email through the signed log (`invitation` records carry `email`, YGG1 §13.3).
- YGG1 versioning (§5): the container and small objects carry a version byte, and a new layout gets a new version; HPKE layouts change through new `purpose` strings. Contract releases follow `specs/README.md` (minor = additive, tagged `specs-v1.N.0`; breaking = a new major schema file).
- WP-43 adds §11.5 (bundle-update signatures) to the same release.

## Scope

- **Spec (`specs/ygg1/README.md`, "Status: version 1.1"):**
  1. **Key modes (§2):** `sealed` is valid only for processor-written objects (derived assets and annotations written by a processor, job logs and failure details). Readers MUST reject `sealed` for every member-written kind, listed.
  2. **Context-bound small objects (§4):** a small-object version 2 whose AAD adds a type-specific `context`: for `entity-meta`, the row kind, the parent's ID (patient for a study, study for a series, series for an asset; none for a patient) and the project ID; for `annotation-payload`, the target kind and ID and the task ref; for project-level types, the project ID. The `revision` field of `entity-meta` becomes a per-row counter the writer increments (the server stores it in plaintext), so a reader that saw revision n rejects n−1. Keep small-object AADs distinguishable from chunk AADs (§8). Readers MUST reject version 1 for the context-bound types.
  3. **Bound grants (§6.1):** new purposes for grants and wraps to processors whose `info` appends the project's log root (32 bytes; `info` stays within 128 bytes). Decide whether `epoch-key` wraps to full-project processors move to a bound purpose too (recommended).
  4. **Processor output signatures (new §6.2):** the processor's Ed25519 identity key signs every object it writes, over a domain-separated message binding the project root, the object ID, the revision, the sealed key and a hash of the ciphertext (for assets: of the container header and the sealed key). Readers MUST verify it against the processor's keys in the replayed log before trusting the object.
  5. **Processor trust anchor (§14.2):** a processor MUST be configured with the project's root (or an admin's Ed25519 key) obtained out of band, and MUST refuse a log that does not match; trust on first use only by explicit opt-in.
  6. **L23 decision:** either a new record type whose invitation commits to a salted hash of the email (with how clients match invitees), or keep `email` and document it in WP-50. Record the choice and reasons here.
- **Implementations:** both libraries (`packages/crypto`; `yggdrasil_processor.crypto`, which needs everything above except bundles) gain the new small-object version, the bound purposes, output signing and verification, and anchor checks in the log replay. Old APIs stay for the types that do not change.
- **Vectors:** new positive and negative vectors for each change (small objects v2 with each context and with mismatched context, revision rollback, bound grants with a wrong root, signatures with wrong signer, object, revision or sealed key; a replay whose root differs from the anchor), generated by `pnpm --filter @yggdrasil/crypto gen` and checked by both languages; the live interop test covers v2 small objects, bound grants and signatures in both directions.
- **Contracts:** the processor API schemas gain the signature fields (optional in JSON Schema so the change stays additive; required by the semantic rules), the `specs/README.md` changelog's Unreleased entry describes v1.1, and `make gen` is clean. If any change turns out breaking under `specs/README.md`, it gets a new major schema file and the release becomes `specs-v2.0.0`; record which.
- **Docs:** `docs/security/test-vectors.md` lists the new vector files; arch §4 records the decisions.

## Out of scope

Using v1.1 in the web app, API, seed and SDK runner (WP-47 to WP-49). The threat model and G2 package text (WP-50). Tagging the release (WP-50).

## Design notes

- Signatures rather than HPKE `mode_auth` for processor outputs: processors already have Ed25519 keys in their signed `processor` records, and both libraries already verify Ed25519; check that pyca's HPKE lacks `mode_auth` before ruling it out, and say so in arch §4.
- Binding the root, not just the project ID, makes a grant fail to open for a processor that pinned a forged log, which closes the H2 scenario even before the anchor is checked.

## Acceptance

- `pnpm --filter @yggdrasil/crypto test` and the Python vector, key, stream and interop tests pass with the new vectors; `YGG_REQUIRE_INTEROP=1 uv run pytest sdk/python-processor/tests/test_crypto_interop.py` passes.
- `pnpm --filter @yggdrasil/crypto gen && git diff --exit-code specs/ygg1/vectors` reproduces the committed vectors exactly.
- Library tests reproduce M2 and H2 at the format level: a `sealed` key is rejected for a member kind; a v2 entity-meta opened with another parent fails `authentication-failed`; a bound grant opened under another root fails; an output whose signature is by another key, or over another sealed key, is rejected.
- `make check` is green and `make gen` has no drift.

## Handoff notes

*Written by the session that executes this WP.*
