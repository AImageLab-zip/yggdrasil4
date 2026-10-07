# WP-50 · Protocol lows, threat model, G2 package and `specs-v1.1.0`

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-B)
- **Depends on:** WP-38 to WP-49
- **Spec:** §4, §8, §18; `specs/ygg1/README.md` §10, §13, §14; `specs/README.md` (changelog); `docs/architecture.md` §4.7, §16; `docs/security/`
- **Findings:** L1, L18, L19, L20, L22, L23, I2, I3 of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md), and the record of every finding's resolution

## Goal

Close the remaining protocol-level findings with a fix or a documented decision, bring the threat model and the G2 package up to date with SEC-A and SEC-B, and release the contracts as `specs-v1.1.0`.

## Inputs from earlier WPs

- **L1 (read only).** `apps/web/src/crypto/deviceKeys.ts:9`: "only the worker opens it" is a convention; IndexedDB is per origin. Any page script (XSS, a malicious dependency) can read the non-extractable device key from `ygg-keys`, fetch `/v1/me/keys`, `subtle.decrypt` the device slot to get the bundle key, and open the bundle: permanent offline theft of the identity on a trusted device, not just session-bound misuse. This answers reviewer question 9: threat-model §3 overstates the worker boundary.
- **L18 (read only).** `apps/web/src/crypto/service.ts:320-321, 365`: first contact fetches the log with `after=0`, so the server sees which clients are on first contact and can target forged logs or substituted keys (limit 3) at exactly them. `apps/web/src/crypto/trust.ts:82`: a trust entry that fails to open is treated as first contact, clearing the pin and any alert, contrary to "never cleared silently".
- **L19 (read only).** `apps/api/src/ygg_api/projects/epochs.py:41-44`: the current-epoch check is server-only. An operator who withholds a rotation from other writers (limit 4) keeps them encrypting under the old epoch, whose key a removed member holds (limit 5): together, a removed member colluding with the operator gets new data. The threat model presents removal as protecting new data.
- **L20 (read only).** `sdk/python-processor/src/yggdrasil_processor/runner.py:315` stores an unsalted SHA-256 of the job parameters in `annotation_revisions.parameters_hash`; the operator can brute-force low-entropy parameters, which spec §4 lists as encrypted.
- **L22 (read only).** `apps/api/src/ygg_api/processors/registration.py` `revoke()` cancels jobs without a `job.cancel` audit event per job.
- **L23.** Every processor token, per-job ones included, and every member receive every invitee's email through the log (`invitation` records, YGG1 §13.3). WP-46 decided whether v1.1 changes this; read its handoff notes.
- **I2.** `apps/web/src/wizard/TemplateActions.tsx:50`: the manifest export Blob holds manifest text the project marked as encrypted; the arch §4.7 justification for that Blob is inaccurate there.
- **I3.** The plaintext de-identification receipt carries `riskFlags` and `standard`, beyond spec §4's "profile, options, tool versions"; the `photo` flag reveals the file format.
- WP-38 to WP-49 handoff notes: every change to the format, the code and the deployment that the package must describe.

## Scope

- **L1:** document the device-key exposure in the threat model (§3 boundary, §5 limit 8) and arch §16, and answer question 9 there; consider binding the device slot to user verification and record the decision.
- **L18:** a trust entry that exists but cannot be opened raises an alert (distinct from "no entry"), with a test; document that first contact is observable.
- **L19:** document the combination of limits 4 and 5 (or mitigate, for example by clients refusing to write under an epoch older than one they have seen elsewhere); say what removal protects.
- **L20:** the SDK computes `parametersHash` as an HMAC under the job parameters' object key (a contract wording change in `specs/processor/api-v1.md`); members' apps verify it the same way.
- **L22:** `revoke()` appends one `job.cancel` audit event per cancelled job, with a test.
- **L23:** document it, unless WP-46 changed the record.
- **I2:** when manifest text is encrypted, the export warns that the file holds it in plaintext and needs a confirmation; correct arch §4.7.
- **I3:** either list `riskFlags` and `standard` in spec §4 (with the reason the server needs them) or move them into the encrypted series metadata; record the choice.
- **Package:** update `docs/security/threat-model.md` (protections and limits after SEC-A and SEC-B, new limits, the answers to the review's points), `code-map.md` (new code in both languages), `test-vectors.md` (new vector files), `README.md` ("Changes to YGG1 since `specs-v1.0.0`" becomes the v1.1 summary). Add a **Resolution** column to the findings of `internal-review-2026-10.md` (fixed in WP-NN with the test that proves it, or documented limit with its section).
- **Release:** move the `specs/README.md` changelog's Unreleased entry to `1.1.0` with the date (or `2.0.0` if WP-46 recorded a breaking change); after merge, push the lightweight tag `specs-v1.1.0` on the merge commit, as G1 did for `specs-v1.0.0`.

## Out of scope

Sending the package to reviewers (the owner's action). The final revision for review is fixed after WP-78.

## Acceptance

- Tests: a corrupt trust entry raises an alert and keeps the project blocked (before: silently re-pinned); `revoke()` writes one `job.cancel` per cancelled job; `parametersHash` is an HMAC and the old SHA-256 is refused; the encrypted-text export asks for confirmation.
- Every finding H1–I4 and every unconfirmed item has a resolution in `internal-review-2026-10.md`, each pointing at a test or a documented limit.
- `pnpm --filter @yggdrasil/crypto test`, the Python crypto tests and `YGG_REQUIRE_INTEROP=1` interop pass; the commands in `docs/security/test-vectors.md` run as written.
- `make check` and `make e2e` are green; the tag `specs-v1.1.0` is pushed after the merge.

## Handoff notes

**What exists**

- **Version 1 refuses the context-bound types** (WP-46/47/49 follow-up). `sealSmallObject` / `openSmallObject` (`packages/crypto/src/small.ts`) and `seal_small_object` / `open_small_object` (SDK `crypto.py`) throw `invalid-argument` for `entity-meta`, `annotation-payload`, `job-log`, `manifest-text`, `audit-reason`, `project-secret`, `project-text`; opening checks length and version first (a version 2 object stays `malformed`). `sealSmallObjectWithNonce` (internal, vectors and bundles) does not check, so `gen-v11-vectors.ts` can still write a version 1 object for `small-objects-v2.json`. Tests that need a pre-1.1 object of a bound type use `sealLegacySmallObject` from the new subpath export `@yggdrasil/crypto/testing` (tests only).
- **Vector decision:** `small-objects.json` regenerated over version 1 types (`job-parameters`, `annotation-draft`, `trust-store-empty`, `draft-store`), same mutations, plus `context-bound-entity-meta` and `context-bound-annotation-payload` (`invalid-argument`). The version 1 layout and AAD did not change; the 1.0 bytes stay at the tag `specs-v1.0.0`. Recorded in YGG1 §9, arch §4.8 and the changelog. Interop (`scripts/interop.ts`, `test_crypto_interop.py`) uses version 1 types too.
- **L20, job parameters (YGG1 §4.2, new):** members derive the `job-parameters` key from the epoch secret (`sealParameters(…, keyOf)` in `crypto/processors.ts`, `scripts/processor.ts`); `parametersHash = hex(HMAC-SHA256(K, "YGG1 parameters-hash" ‖ plaintext))`, SHA-256 of the empty string without parameters. `packages/crypto/src/parameters.ts` (`parametersHash`, `NO_PARAMETERS_HASH`), SDK `parameters_hash`, `NO_PARAMETERS_HASH`; the runner states the HMAC. Vectors `parameters-hash.json` (generated by `gen-v11-vectors.ts`, with the refused `sha256`). API: `JobDetail.parameters` (the sealed `GrantedPayload`) and `statedParametersHashes` (distinct hashes of the job's result revisions). Web: worker `openJobParameters(projectId, stored | null)` → `{ text, parametersHash }`; `jobParametersQuery` and a Parameters section in the Jobs panel (`data-guide="job-parameters"`, mismatch alert `job-parameters-mismatch`). Contract descriptions (`annotation/envelope-v1`, `results-request-v1`, `processor/api-v1.md` §2) updated, no schema change.
- **L22:** `processors/registration.py` `revoke(db, processor, actor_id)` appends one `job.cancel` per cancelled job (with its site), for both the token revocation and the signed removal.
- **L18:** `crypto/trust.ts`: entries carry `keyId` (hex of the identity's Ed25519 public key). An entry of another `keyId` is deleted (an identity reset: start over); one of this identity, or without `keyId`, that does not open is `unreadable`: `project()` returns `{ state: null, alert: "unreadable" }` (new `LogAlert`, shown by `KeyNotice`), never overwritten; `seenKeys()` returns `"unreadable"`, `noteSeenKeys` leaves it alone and `review` asks for a safety code (new reason `trust-unreadable`, message in `pages/Members.tsx`). `service.ts` has `VerifiedProject` (what `requireProject` returns).
- **I2:** `wizard/TemplateActions.tsx` asks for confirmation (`wizard-export-plaintext` alertdialog) before exporting when `wizard.encryptText`; arch §4.7 corrected.
- **I3:** decision: keep the receipt plaintext and list `standard` and `riskFlags` in spec §4 (and §7's step 7), reason in arch §3 (receipt bullet).
- **L1, L19, L23, first contact (L18):** documented: threat model §3, §4, limits 3, 8, 17, 18; arch §16; L1 decision (device slot not bound to user verification) recorded in both.
- **Package:** `threat-model.md` (intro, §1 table, §3 worker boundary and first contact, §4 operator/removed member/processor/injected code, limits 3, 8, 11 rewritten and 17–22 new, new §7 "Changes made in Phase 1b", questions 2, 3, 6, 9 updated and 12–13 new), `code-map.md` (1.1 modules in both languages, browser, server and SDK rows), `test-vectors.md` (`parameters-hash.json`, `keys-bundle-updates.json`, the new `small-objects.json`), `README.md` (v1.1 summary; status sentence), `internal-review-2026-10.md` (a *Tracking and resolution* table: every finding H1–I4, the sweep gap and the eleven unconfirmed items, each with its WP and test or limit; every test name checked to exist).
- **Release:** `specs/README.md` changelog: Unreleased → **1.1.0 (7 October 2026)**, status line; landing `specs.mdx` mentions 1.1.0. YGG1 summary lists §4.2.

**Regression tests first**

- L22: `test_processors.py::test_revocation_audits_every_cancelled_job` failed on the old `revoke()` (no `job.cancel` for the open jobs).
- L18: with the old catch (`return undefined`), the three trust-store tests of `crypto/projects.test.ts` failed (the corrupt entry re-pinned as a first contact, the seen keys came back empty).
- L20: `test_runner.py::test_a_job_runs_end_to_end` and `test_processor_sdk.py::test_threshold_processor_end_to_end` now assert the HMAC and that the plain SHA-256 is not it (the old runner stated the SHA-256); `processors.test.ts` checks `openJobParameters` and that a random-key (pre-WP-50) payload is `authentication-failed`.
- Version 1 refusal: `stream.test.ts` / `test_crypto_stream.py` cases for every bound type, and the two new vector negatives.

**Verification** (this session)

- `make check`: green (pytest 1078 passed, 6 skipped; web 336; crypto 328; specs 317; the other suites).
- `pnpm --filter @yggdrasil/crypto test`: 328 passed. The Python crypto command of `test-vectors.md`: 356 passed, 1 skipped. `YGG_REQUIRE_INTEROP=1 … test_crypto_interop.py`: 1 passed. SDK on Python 3.10 (`uv run --isolated …`): 412 passed, 1 skipped. `pnpm --filter @yggdrasil/crypto gen && git diff --exit-code specs/ygg1/vectors`: no diff; `make gen`: clean.
- `make e2e` (fresh-seeded `ygg_e2e`): 66 passed, 2 skipped (opt-in), 1 failed: `requests.spec.ts` "a superadmin suspends, reinstates and resets an account" with `TypeError: fetch failed`, the known flake WP-53 covers; a rerun of that file passed (5 passed). Among the passes: `processors.spec.ts` and the golden path (jobs with derived parameters, the SDK stating the HMAC), `wizard*.spec.ts`, `binding.spec.ts`, the a11y routes.

**Deviations**

- L20 went beyond "the SDK computes an HMAC": members could not open parameters (random key, sealed to the processor only), so nothing could check the hash. The parameters' key is now derived like every member-written key, the job detail returns the sealed parameters and the stated hashes, and the Jobs panel checks them. Parameters written before WP-50 cannot be opened by members (the panel shows the error).
- `small-objects.json` (a 1.0 vector file) changed content; the alternative (keeping positive vectors a 1.1 reader must refuse) contradicted the spec.
- The tag `specs-v1.1.0` is **not pushed** by this session (owner's action, below).

**Follow-ups**

- **Owner:** push the lightweight tag on the merge commit: `git switch main && git pull && git tag specs-v1.1.0 <merge commit> && git push origin specs-v1.1.0`.
- Reviewer question 13: the HMAC reuses the AEAD key `K`; if reviewers prefer, derive a separate HMAC key from `K` (a vector change).
- Not implemented for L19: clients refusing to write under an epoch older than one seen elsewhere (threat model limit 17).
- Alerts (the new `unreadable` included) have no recovery path in the UI but clearing site data; WP-74 (keys UX) could offer "forget this project's trust after comparing safety codes".
- The remaining Phase 1 limits listed by WP-46–49 (SDK does not verify processor-written inputs; badges use the server's copy; admin-key anchor not on the CLI) are now threat model limits 11, 20 and §4.6.
- Existing dev data: jobs created before WP-50 show "cannot be decrypted" under Parameters; run them again. The play worktree was not touched.

**Gotchas**

- `@yggdrasil/crypto/testing` must stay out of application code (nothing enforces it yet).
- `ProjectTrust` is a union: an `unreadable` alert has `state: null`; use `requireProject` (returns `VerifiedProject`) before reading `trust.state`.
- `trustStore(key, userId, keyId)` needs the identity's Ed25519 public key in hex.
