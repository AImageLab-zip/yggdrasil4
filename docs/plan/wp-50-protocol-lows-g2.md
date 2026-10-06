# WP-50 · Protocol lows, threat model, G2 package and `specs-v1.1.0`

- **Status:** todo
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

*Written by the session that executes this WP.*
