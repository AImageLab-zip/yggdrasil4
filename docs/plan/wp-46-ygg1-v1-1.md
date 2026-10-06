# WP-46 · YGG1 v1.1: context binding, grant binding, output signatures; vectors

- **Status:** done-with-followups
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

**What exists**

- **Spec** (`specs/ygg1/README.md`, "Status: version 1.1" with a summary at the top):
  - §2.3 key modes by writer: members `derived`, processors `sealed`; only processors write `job-log`, only members write patients, studies, series and project-level text; `asset` and `annotation` take either writer. Readers reject anything else with `rejected`.
  - §4.1 small objects version 2: `u8(2) ‖ nonce ‖ AEAD(K, nonce, A₂, pt)`, `A₂ = "YGG1" ‖ u8(2) ‖ u8(len(type)) ‖ type ‖ objectId ‖ u32be(revision) ‖ H(context)`. **Contexts** (what WP-47 to WP-49 must pass):
    - `entity-meta`: `projectId ‖ u8(len(kind)) ‖ kind ‖ parentId` (patient: no parent; study → patient ID; series → study ID; asset → series ID). `revision` is a per-row counter: 0 on the first write, +1 on every rewrite of that row's `enc_meta`; readers keep the highest verified and reject a lower one (`rejected`).
    - `annotation-payload`: `projectId ‖ u8(len(targetKind)) ‖ targetKind ‖ targetId ‖ u8(len(task)) ‖ task`, `task` the revision's task ref `<task id>@<manifest version>`; `revision` the annotation revision. Processors' payloads use it too.
    - `job-log`: `projectId ‖ jobId` (log lines and failure details).
    - `manifest-text`, `audit-reason`, `project-secret`, `project-text`: `projectId`.
    - Other types (`job-parameters`, bundles, slots, local stores, `annotation-draft`) stay version 1.
  - §6.1 bound purposes `bound-object-key-grant` and `bound-epoch-key`: `info` ends with the 32-byte log root (≤ 121 bytes). Grants to processors and full-project wraps to processors use them; members' wraps keep `epoch-key`.
  - §6.2 output signatures: `SIG(processor Ed25519, "YGG1-OUT" ‖ u8(1) ‖ root ‖ processorId ‖ u8(len(type)) ‖ type ‖ objectId ‖ u32be(revision) ‖ u32be(epoch) ‖ sealedKey ‖ H(content))`, type `asset` (content = the 37-byte container header), `annotation-payload` or `job-log` (content = the sealed small object). Readers look the processor up in the replayed log (`rejected` if absent) and verify (`authentication-failed`). Sealed keys are therefore never re-sealed.
  - §14.2 processor trust anchor: a root, or an admin's Ed25519 key that must sign some record of the first replay; TOFU only by explicit opt-in. §10 adds the `"YGG1-OUT"` domain; §5 widens `rejected`; §8 the AAD-length argument; §9.1 the new vectors; §12.3 bound processor wraps; §14.4 the L23 limit.
- **TypeScript** (`packages/crypto`): `src/bound.ts` (`encodeBoundContext`, `boundAad`, `sealBoundObject`, `openBoundObject(key, sealed, { context, objectId, revision }, { minRevision })`, `BoundContext` union), `src/output.ts` (`checkKeyMode`, `outputMessage`, `signOutput`, `verifyOutputSignature`, `verifyOutput(state, output, signature)`), `hpke.ts` (`SealContext.root`, `BOUND_PURPOSES`), `epoch.ts` (`wrapEpochKeyForProcessor(projectId, key, x25519, root)`, `openEpochChain(…, { root })`), `log.ts` (`ReplayOptions.anchorSigner`). All exported from `index.ts`.
- **Python** (`yggdrasil_processor.crypto`): `BoundContext` (`entity_meta`, `annotation_payload`, `job_log`, `project_text`), `encode_bound_context`, `bound_aad`, `seal_bound_object`, `open_bound_object(…, min_revision=)`, `check_key_mode`, `Output`, `output_message(root, output)`, `sign_output(seed, root, output)`, `verify_output_signature`, `verify_output(state, output, signature)`, `root=` on `hpke_info` / `seal_key` / `open_key` / `open_epoch_chain`, `anchor_signer=` on `replay_log`.
- **Vectors** (`specs/ygg1/vectors`, generated by `packages/crypto/scripts/gen-v11-vectors.ts`, now the third step of `pnpm --filter @yggdrasil/crypto gen`): `small-objects-v2.json`, `hpke-bound.json`, `key-modes.json`, `output-signatures.json` (signer and root are `keys-log.json`'s processor and root), `log-anchors.json` (with an operator-forged history of the same project). Checked by `packages/crypto/tests/v11.test.ts` and `sdk/python-processor/tests/test_crypto_v11.py`; the live interop (`scripts/interop.ts`, `test_crypto_interop.py`) now also carries v2 small objects, all four purposes (bound ones with a root) and output signatures, both directions.
- **Contracts:** `common/v1` `Ed25519Signature` and an optional `signature` on `SealedPayload` (results, log lines, failure details); `upload-request-v1` an optional `signature` per asset; `GrantedPayload` and `processor/api-v1.md` §2 name the bound purposes, the anchor and the signatures. Fixtures for both. Changelog: the Unreleased entry starts with YGG1 1.1. **Not breaking**: the release stays `specs-v1.1.0` (WP-50 tags it).
- **Docs:** `docs/architecture.md` §4.8 (decisions), §4.4 and §4.6; `docs/security/test-vectors.md` lists the files and test files.

**Decisions**

- `H(context)` in the AAD, not the raw context: fixed AAD length per type (≥ 65 bytes), never a chunk AAD (61) or a version 1 AAD (25–57).
- Full-project wraps to processors move to `bound-epoch-key` (recommended by the WP).
- Signatures, not HPKE `mode_auth`: checked that pyca `cryptography` 50.0.2's `Suite.encrypt(plaintext, public_key, info=None)` has no sender key (base mode only); `@hpke/core` 1.9 would have it, but one language is not enough.
- The signature binds `processorId` too, so one key pair registered twice cannot pass one registration's output off as the other's.
- **L23: keep `email`** in `invitation` records and document it (§14.4; arch §4.8). A salted hash is open to a dictionary search by anyone holding the log, the server knows emails anyway, and signed records cannot be rewritten, so a new record type would protect only future invitations at the cost of a second invitation path everywhere. WP-50 documents it in the threat model.
- Key-mode violations, rollbacks, unknown processors and anchor mismatches are `rejected`; a v1 object where v2 is required is `malformed`.

**Verification** (all run in this session)

- `make check`: green (pytest 1049 passed, 6 skipped; crypto 321, web 318, specs 314 and the other suites).
- `pnpm --filter @yggdrasil/crypto test`: 321 passed (125 in `v11.test.ts`).
- `uv run pytest sdk/python-processor/tests/test_crypto_{vectors,rfc9180,keys,stream,v11}.py`: 343 passed, 1 skipped (the byte-by-byte stream case for large vectors, as before).
- `YGG_REQUIRE_INTEROP=1 uv run pytest sdk/python-processor/tests/test_crypto_interop.py`: 1 passed.
- The SDK on Python 3.10 (`uv run --isolated --no-project --python 3.10 … pytest sdk/python-processor/tests`): 390 passed, 1 skipped.
- `pnpm --filter @yggdrasil/crypto gen && git diff --exit-code specs/ygg1/vectors`: no diff. `make gen`: clean tree.
- Format-level reproductions: `checkKeyMode`/`check_key_mode` reject `sealed` for every member kind (`key-modes.json`, "M2: a sealed key is refused…"); `small-objects-v2.json` `study-moved-to-another-patient` (and the series, asset, target, task, job cases) fail `authentication-failed`; `hpke-bound.json` `another-root` and the H2 tests fail to open under a forged root; `output-signatures.json` `signed-by-another-key` and `another-sealed-key` fail `authentication-failed`; `log-anchors.json` `forged-history-real-root` and `forged-history-real-admin-key` are `rejected`.

**Follow-ups**

- The spec says readers MUST reject version 1 for the context-bound types, but `openSmallObject` / `open_small_object` still accept it for every type so that the apps keep working until they move. Once WP-47 to WP-49 have moved every writer and reader, make the version 1 functions refuse the context-bound types (`invalid-argument`) and drop the transition note in arch §4.8.
- WP-47: the API stores the `entity-meta` revision per row (spec §4 plaintext column) and requires the next value; the web index cache remembers the highest per row and passes it as `minRevision`. Existing dev data is version 1: `make seed` again.
- WP-48: `--root` / `YGG_PROCESSOR_ROOT` feed `replay_log(root=…)` (or `anchor_signer=`); the SDK opens grants with `root=state.root` and full-project wraps with `open_epoch_chain(…, root=…)`; the web uses `wrapEpochKeyForProcessor` and `sealKey(…, { purpose: "bound-object-key-grant", root })`.
- WP-49: the SDK signs with `sign_output(keys.ed25519_seed, state.root, Output(…))` and sends `signature`; the API's own Pydantic `SealedPayload` and upload models (`apps/api/src/ygg_api/processors/schema.py`, `outputs.py`) do not accept `signature` yet (`extra` is forbidden), so add it there with the storage.

**Gotchas**

- `BoundContext` of a patient must carry `parentId: null` explicitly in TypeScript (`undefined` is refused as "a patient has no parent…" mismatched); Python uses `parent_id=None`.
- `verifyOutput` takes the replayed `LogState` and uses its root; to check against another root build the message with `verifyOutputSignature`.
- `gen-v11-vectors.ts` reads `keys-log.json`, so it must run after `gen-key-vectors.ts` (the `gen` script does).
- The GitGuardian GitHub App flagged fresh test private keys in `hpke-bound.json` as high-entropy secrets (it ignores `.gitguardian.yaml`; the dashboard exclusion of `specs/ygg1/vectors/**` is still the owner's action). The bound grants now reuse `hpke.json`'s recipient keys rather than new ones; new vector files with fresh `…PrivateKey` fields will be flagged again.
