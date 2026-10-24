# Yggdrasil 4: cryptography review before G2

A cryptography review of the G2 package, run before it goes to the external reviewers, in the manner of the [internal review](internal-review-2026-10.md). It is part of the package ([README.md](README.md)): the external reviewers see what it found and how each finding is handled.

- **Revision:** `main` @ `d1b6d97` (the G2 revision closing Phase 1b, with PR #100). Line numbers in the findings refer to it.
- **Date:** 10 October 2026.
- **Mode:** read-only. The reviewer read YGG1 (`specs/ygg1/README.md`) in full, both reference implementations (`packages/crypto/src/*`, `sdk/python-processor/src/yggdrasil_processor/crypto.py`, `trust.py`, `runner.py`), the crypto worker's RPC surface (`apps/web/src/crypto/service.ts`), the web paths that build grants and scopes, the export worker and the export link handling, and spot-checked the internal review's H and M resolutions. Parts of the web app, export and internal-review sweeps were done with helper agents; the cited lines of every finding were re-read before it was included.
- **Tests run, all passing:** `pnpm --filter @yggdrasil/crypto test` (338 passed); the Python crypto, vector, trust and interop tests with `YGG_REQUIRE_INTEROP=1` (382 passed, 1 skipped by design).
- **Severity:** H (high), M (medium), L (low), I (informational). Each finding's *Scope* says whether its fix needs a YGG1 change (and therefore a contracts release, `specs/README.md`) or code and docs only.
- **Resolution:** each finding has a *Resolution* line, and the table at the end sums them up. The fixes came in eight batches (*Fix batches*, below), merged as PRs #101 to #107 (batches 7 and 8 together). All 19 findings were resolved: 15 fixed, 1 noted for the next format version (G2-I1) and 3 documented as limits (G2-L6, G2-I3, G2-I4). The G2 review's first round ([g2-review-1.md](g2-review-1.md)) reopened four of them (G2-H2, G2-L3, G2-L5, G2-I2); their sections and the table say how.

**Count by severity:**

| Severity | Findings |
| --- | --- |
| High | 2 |
| Medium | 7 (G2-M7 found during the fixes, batch 5) |
| Low | 6 |
| Info | 4 |

---

## Answers to the five questions

**1. Is the YGG1 format sound?** Mostly yes, with two gaps.

What is sound:
- **Derived keys:** keyed BLAKE2b under an HKDF'd epoch secret, with a label and a fixed-length ID. This is a sound PRF construction (reviewer Q1).
- **Asset container:** STREAM-like, with the header hash, asset ID, index and last flag in every chunk's AAD, and the length fixed by the header. Truncation, extension, reordering and cross-asset swaps are covered, and so are single-chunk range reads (Q4).
- **AAD separation:** small-object AADs are domain-separated from chunk AADs by length (v1 25–57 bytes, v2 ≥ 65, chunks 61). No cross-type or cross-version confusion was found (Q3).
- **HPKE `info`:** binds purpose, subject, epoch and the recipient's key ID. Bound purposes add the root, which does close H2 for job processors (Q2).
- **Rest of the format:**
  - The epoch chain and CAS rotation (Q7).
  - Bundle slots and their domain separation (Q5).
  - The signed-log rules.
  - Output signatures (Q12).
  - The HMAC parameters hash (Q13): reusing the AEAD key is acceptable, but derive a subkey at the next version (G2-I1).

The two format-level gaps:
- **G2-H1:** a safety code binds two identities but not the project's log root. Comparing codes therefore does **not** detect a forged project history that lists the real admin's real keys. This is what YGG1 §14.4, threat-model limit 3 and the alert reset (start over after a trust alert) rely on.
- **G2-H2:** export key grants and export parameters are not bound to the export (its ID and destination). A server can replay an institution worker's grants into a new export with destination `host`.

A smaller one, **G2-L3:** `job-parameters` are not bound to their job.

**2. Are the two implementations faithful?** Yes, at the primitive level.
- TypeScript and Python match the spec and each other: vectors, RFC 9180 vectors and the live interop check all pass.
- Library use is correct:
  - Lengths are checked before AEAD and HPKE operations.
  - TS uses constant-time compares (`sodium.memcmp`). Python compares public data with `!=`, which is fine for public values.
  - Ed25519 verification is libsodium strict in both, and PyNaCl enforces 64-byte signatures.
  - Record decoding is canonical. Range checks on epoch, revision, u32 and length are present.
  - The v1 functions refuse context-bound types, so there is no v1 downgrade.
  - `checkKeyMode` is applied, and bound purposes are refused without a root and vice versa.
  - Streaming decryption authenticates every chunk and detects truncation and trailing bytes at `finish()`. The SDK also checks the header's epoch and key mode against the lease.
- The one API-level weakness: the worker RPC `encryptChunks` re-seals any page-supplied header and plaintext under a deterministic nonce, which makes it a nonce-reuse oracle (G2-L1).

**3. Does the web app keep its promises?**
- **Keys:** yes. No RPC returns key bytes (identity, bundle key, `sk_e`, `S_e`, object keys). Wraps and grants go only to keys from the replayed log.
- **Plaintext only in memory:** yes. No Blob, object URL, Cache or localStorage for patient data. Local stores are sealed.
- **Verification before use:** has real gaps. Several paths take IDs or parent links from the server instead of from what was verified:
  - Per-job grant scope can be widened by ID substitution (G2-M1). This defeats M3.
  - Export scope, the same way (G2-M2).
  - The series viewer binds asset metadata to the server's parent column (G2-M3).
  - The revision floor (`minRevision`) can be reset by the server (G2-M4).
  - "My annotation" lookup does not check target or task (G2-L2).
  - Export resume uses the server's worker and destination (G2-M5).

**4. Are the honest limits complete and correct?** Not quite.
- **Misstated:**
  - Limit 3, YGG1 §14.4 and threat-model §4 say safety codes detect a forged first contact, and that resetting an alert "after comparing a safety code with an admin of the new history" is safe. Both are false while codes do not bind the root (G2-H1).
  - Limit 15 says an institution-run worker keeps the export zero-knowledge towards the host. That fails under G2-H2.
- **Worse than stated:** limit 19 and §4 claim a reader that has seen a revision detects rollback; G2-M4 resets that floor.
- **Missing:**
  - Processors and export workers keep no revision floor and never verify the manifest against the log (G2-M6, G2-L6).
  - A server-triggered identity reset re-creates first contact everywhere (G2-L6).
  - Unbound job parameters (G2-L3).
  - A removal record without its rotation is locally detectable but not checked (G2-I2).

**5. Is export sound?** The link mechanics are sound:
- 256-bit token, SHA-256 at rest, token in a fragment, `no-referrer`, redacted logs.
- 100-bit code in a header, salted hash, `compare_digest`, rate limits checked before comparison.
- Expiry and revocation checked per request, presigned URLs capped at the remaining lifetime, inert download headers, the sweep, and the `export-link` small-object binding.

The key-grant side is not sound:
- **G2-H2:** grants and parameters are not bound to export ID or destination.
- **G2-M5:** resume grants to whatever worker the server names, and `grantKeys` does not require entry `export`.
- **G2-M2:** export scope accepts server-substituted asset IDs.
- **G2-L4:** an institution worker leaves plaintext partials after failed or cancelled exports, and those are never purged or confirmed.

The bundled worker's root-from-server is limit 15 as stated.

---

## Findings

### G2-H1 — Safety codes do not bind the project root, so neither first contact nor the alert reset detects a forged history

- **Location:**
  - `specs/ygg1/README.md:620-631` (§15) and `:615` (§14.4)
  - `packages/crypto/src/identity.ts:124-135` (`safetyCode`)
  - `apps/web/src/crypto/service.ts:914-947` (`reset`), `:810-814` (`safetyCodeWith`)
  - `docs/security/threat-model.md:53, 75` (§4 and limit 3)
- **Evidence:**
  - `d = H("YGG1 safety-code" ‖ A ‖ B)` covers the two parties' public identities only.
  - Log replay (§14.1) lets any admin of a log admit any public keys: a `member-key` for a pending `invitation`, then a `role-change` to `admin`. None of this needs the admitted person's signature.
  - `reset()` replays the new log from `seq` 1, requires the named user to be an admin in it, and compares the code of that admin's keys. Then it re-pins the new root (`service.ts:921-944`).
- **Attack:**
  1. The operator forges a history of project P: genesis by a ghost admin G, the real admin Alice admitted with her **real** keys and promoted to admin, the victim admitted, an `epoch` record with the operator's `pk_e` and a wrap of it to the victim. G may even remove itself afterwards.
  2. The operator serves this log either to a new member at first contact, or to an existing member after forcing an alert with a fork.
  3. The victim calls Alice to compare safety codes. Both identities are real, so the codes match.
  4. The victim's client accepts or re-pins the forged root. Everything the victim uploads or annotates is then under the operator's epoch key.
- **Impact:**
  - The documented detection for limit 3 does not hold.
  - The alert reset turns any alert into a silent re-pin of an operator history, once the user follows the designed procedure.
- **Fix (spec):** define project safety codes that bind the root, for example `d = H("YGG1 safety-code-2" ‖ root ‖ A ‖ B)`, or require comparing a short root fingerprint alongside the code. Use the project-bound code in `reset()`, the member review dialog and the Projects page. Keep the v1 identity-only code only where no project is involved.
- **Docs:** fix YGG1 §14.4, threat-model §4 and limit 3.
- **Scope:** YGG1 spec change (§15, new vectors in `keys-safety-codes.json`; contracts bump), code (TS `identity.ts`, `service.ts` reset and review, UI), docs.
- **Resolution:** **Format fixed in batch 1** (YGG1 1.2, §15.1 project safety codes, §14.2 and §14.4; PR #101): `projectSafetyCode` in `packages/crypto/src/identity.ts`. Tests: `packages/crypto/tests/keys.test.ts` › "project code %s" and "a forged history with the same people gives another project code (G2-H1)", vectors `keys-safety-codes.json` (`project[]`). **Adopted in batch 2** (PR #102): `reset()`, the key-change review and the Members page's code (`safetyCodeWith` in `apps/web/src/crypto/service.ts`, over the pinned root, or the replayed root on a reset), and the Projects page's codes for invitees, who read and pin the log through `GET /v1/me/invitations/{project_id}/log`; threat-model §4 and limit 3, architecture §4.5 and §16. Tests: `apps/web/src/crypto/trust.test.ts` › "refuses a forged history that lists the real admin's real keys (G2-H1)" (the attack of this finding: the root-bound code and the old identity code both refused) and "shows a newcomer the code over the root it pinned at first contact (G2-H1)"; `crypto/members.test.ts` › "asks for the safety code when a member's keys change"; `apps/api/tests/test_members.py::test_invite_keys_wrap_active` (the invitation log); `e2e/keys.spec.ts` and `e2e/members.spec.ts` (reset and confirmation with project codes).
- **Qualified by the G2 review, round 1** ([g2-review-1.md](g2-review-1.md), finding R1-M1): the project safety code holds for the forgery it fixed, but it binds the genesis record only, so the reset built on it re-pinned a rolled-back or same-root forked history after a matching code. Fixed in R1 batch 3 (PR #110): no code clears a history of the pinned root that lacks the pinned head.

### G2-H2 — Export grants and parameters are not bound to the export, so the server can replay them into a host-destination export

- **Location:**
  - `apps/web/src/crypto/processors.ts:64-117` (grants: purpose, subject, epoch and root only)
  - `apps/web/src/crypto/service.ts:1850-1880` (`sealExportParameters`, context `projectId` only, random object ID)
  - `sdk/python-processor/src/yggdrasil_processor/export/worker.py:322-352` (`open_grant`, `parameters`) and `:1433-1437` (`destination = self.lease["destination"]`, checked only against the worker's own descriptor)
  - `sdk/python-processor/src/yggdrasil_processor/export/export-worker.json:8` (`"destinations": ["host", "worker"]`)
  - `specs/ygg1/README.md:196`
  - `specs/export/parameters-v1.schema.json` (no export ID, no destination)
- **Evidence:** nothing the admin's client seals or signs names the export ID or its destination. The lease supplies both.
- **Attack:**
  1. An admin runs export A on an institution worker W with destination `worker`, the configuration limit 15 calls zero-knowledge towards the host.
  2. The operator creates export row B: worker W, destination `host`, A's stored parameter payload and A's grants.
  3. W replays the log against its anchor and every grant opens. W uploads a plaintext zip under `exports/`, which the operator reads.
  4. No admin acts, and the audit trail is server-written.
- The same replay can re-run any earlier export to another link.
- **Impact:** defeats limit 15's zero-knowledge claim for institution workers that allow `host` (the shipped default). Worse than limits 14–16 state.
- **Fix:**
  - Bind the export ID into what the worker opens:
    - make `export-parameters` context `projectId ‖ exportId`, and make the parameters carry the destination (and days);
    - and/or add an export-bound grant purpose whose `info` ends with `root ‖ exportId`.
  - The worker must refuse a lease whose export ID or destination differs from the opened parameters.
  - Until then, document it and ship institution descriptors with `destinations: ["worker"]`.
- **Scope:** YGG1 spec change (§4.1 context of `export-parameters`, possibly a new §6.1 purpose; vectors; contracts bump), plus `specs/export/parameters-v1`, web, SDK, docs.
- **Resolution:** **Format fixed in batch 1** (YGG1 1.2, §4.3 `bound-export-parameters` bound to the export ID and destination, §6.1 purpose `export-key-grant` bound to the root and the export ID; client-chosen export IDs, `id` of the export create request; PR #101). Tests: `packages/crypto/tests/v11.test.ts` › "an export grant opens only for its export and root (G2-H2)"; `sdk/python-processor/tests/test_crypto_v11.py::test_export_grant_opens_only_for_its_export`, `::test_parameters_bound_to_their_job_and_export`; vectors `export-*` in `hpke-bound.json` and `small-objects-v2.json`; `apps/api/tests/test_exports.py::test_client_chosen_export_id`. **Adopted in batch 2** (PR #102): the web app picks the export ID first and seals and grants only with them (`sealExportParameters`, `grantExportKeys` in `apps/web/src/crypto/service.ts`, `export/create.ts`); the export worker opens only `export-key-grant` for its lease's export ID and `bound-export-parameters` for its lease's export ID and destination (`export/worker.py`); `scripts/export.ts` likewise; limit 15 and §4 of the threat model. Tests: `sdk/python-processor/tests/test_export.py::test_a_replayed_export_fails_unread` (the attack: a `worker` export replayed as `host`, as a new export and as the same one) and `::test_pre_1_2_exports_are_refused`; `apps/api/tests/test_export_worker.py::test_a_destination_changed_by_the_server_fails_unread` (the real stack: the destination changed in the database); `apps/web/src/crypto/processors.test.ts` › "seals export parameters and grants bound to the export, for its worker only".
- **Reopened by the G2 review, round 1** ([g2-review-1.md](g2-review-1.md), finding R1-H1): the fix does not hold for the destination. Binding is not authentication: anyone can seal a key to the worker's public key, so the server could seal parameters of its own for the real export ID and `host`, and every real grant (bound to the export ID, not the destination) still opened. Replay under a new ID stays refused. Fixed by the export statements of YGG1 1.3 (R1-H1, PR #108).

### G2-M1 — Per-job grant scope can be widened by server ID substitution (the M3 resolution does not hold)

- **Location:** `apps/web/src/processors/inputs.ts:234-238`, `:268-283`, `:327-332`.
- **Evidence:**
  - Derived assets named by a verified payload: the code fetches `GET …/assets/{assetId}`, then calls `add("asset", asset.id, asset.encMeta)`. The ID granted is the **response's**, it is never compared with `assetId`, and its `enc_meta` is not opened.
  - `within()` and the target lookup use `rowOf(projectId, kind, id)` and verify the returned row against the server's own `parentId`, with no `row.id === id` check. The job target's parent is not checked against the verified index.
- **Impact:** the server can make the member's worker grant to a per-job processor the key of any object of the project, for example another patient's source asset. This defeats "a per-job grant covers only objects the triggering member verified to lie inside the job's target" (threat model §4, M3). It matters when the operator runs or colludes with the processor.
- **Fix:**
  - Require `returned.id === requested id` after every single-row GET (in `rowOf` and the asset GET), and grant `assetId`.
  - Open the asset's `enc_meta` bound to the expected parent before adding it.
  - Check the target's parent against the verified index.
- **Scope:** code.
- **Resolution:** **Fixed in batch 3** (PR #103). One verification path for server IDs and parents, `apps/web/src/data/verify.ts`: `fetchRow` refuses a single-row answer for another ID than the one asked (`substituted-row`), and `jobInputs` uses it for the target, for every row `within()` walks up, and for derived assets, which are granted under the ID the verified payload names. A member's derived asset is granted only when its `enc_meta` opens against its series and that series lies inside the target; a processor's (sealed, no metadata) is bound by the signed payload naming it. The target's parent needs no separate index check: the target row, now the one asked for, opens only against the parent its writer sealed. The internal review's M3 resolution now points here. Tests: `apps/web/src/data/verify.test.ts` › "per-job scope (G2-M1)": "refuses a target the server substituted" and "grants a derived asset under the ID the payload names, inside the target only" (substituted mask; another patient's mask named by a payload); all fail on the code before this fix.
- **Round 1 (R1):** holds; nearby gaps were R1-M4 (the job's level and modality from the server's descriptor copy) and R1-L7 (a processor's asset granted on the signed payload alone, a member's mask relabelled `sealed`), fixed in R1 batch 4 (PR #111, [g2-review-1.md](g2-review-1.md)).

### G2-M2 — The export scope has the same ID substitution

- **Location:** `apps/web/src/export/inputs.ts:340-353`.
- **Evidence:** after `names(payload, assetId)`, the code calls `inputs.set(asset.id, …refOf(asset.id, asset.encMeta))` with the response's ID, unchecked and unopened.
- **Impact:** the server can add any project asset to an admin's export. That contradicts "the server cannot widen an export by listing extra IDs" (threat model §4). With an institution worker and a `host` destination, the operator reads unselected images.
- **Fix:** as G2-M1: check the ID, use `assetId`, open the metadata against the expected parent.
- **Scope:** code.
- **Resolution:** **Fixed in batch 3** (PR #103), with G2-M1's `fetchRow`: `collectInputs` takes a derived asset under the ID the payload names, never the response's, and a member's only when its series is one of the export's verified series and its `enc_meta` opens against it. Test: `apps/web/src/data/verify.test.ts` › "export scope (G2-M2)" (substituted mask refused, another patient's mask `outside-selection`).
- **Round 1 (R1):** holds; the nearby gap R1-L7 (a `sealed` asset granted without its own output signature) is fixed in R1 batch 4 (PR #111, [g2-review-1.md](g2-review-1.md)).

### G2-M3 — The series viewer binds asset metadata to the server's parent column, so moved rows are not detected

- **Location:** `apps/web/src/data/assets.ts:425-445` (`seriesAssetsQuery`: `parentId: row.seriesId`).
- **Evidence:** the bound context is built from the listing's own `seriesId` column, not from the `seriesId` the page asked for.
- **Impact:** the server can list another patient's assets under series S. They verify against their true parent and are shown, and can be annotated, as S's images. This is the moved-row attack §4.1 and threat-model §4 say is detected, and it is a clinical misattribution risk. The job and export paths do this correctly.
- **Fix:** `parentId: seriesId`, and drop rows whose `seriesId` differs.
- **Scope:** code.
- **Resolution:** **Fixed in batch 3** (PR #103). `seriesAssetsQuery` keeps only rows whose `seriesId` is the series asked for (`underParent`, `data/verify.ts`) and opens them against that series, not their column, so another patient's asset listed there is dropped, or, with its column rewritten, fails as `authentication-failed` and is counted unreadable. Test: `apps/web/src/data/verify.test.ts` › "series viewer (G2-M3)". The member's derived masks, read by ID in `annotate/labelmaps.ts`, also go through `fetchRow`.

### G2-M4 — The server can reset the revision floor

- **Location:**
  - `apps/web/src/data/sync.ts:48-57` (on a `sync-expired` 410 it calls `index.clear()`)
  - `apps/web/src/data/projectIndex.ts:139-152` (`clear()` also clears `revisions`) and `:185-187` (a tombstone deletes the row's floor)
- **Impact:** the server answers `sync-expired` once, or tombstones and resurrects a row, then serves an older `enc_meta` revision of a row the reader has already verified, and it is accepted. Contradicts YGG1 §4.1 ("one that serves an older revision of a row the reader has seen is detected") and is worse than limit 19.
- **Fix:** keep `revisions` across `clear()`, keep a floor for tombstoned IDs, and persist both in the index cache.
- **Scope:** code.
- **Resolution:** **Fixed in batch 4** (PR #104). A floor only ever rises (`ProjectIndex.raise`): `clear()` keeps `revisions`, a tombstone keeps its row's floor, and a delta never removes one, so snapshots and deltas in the index cache (format unchanged, snapshot version 2) carry them. The same reset through a 404 is closed too: `forgetProject` replaces the index cache with a snapshot of the floors alone (`floorsOnly`: IDs and numbers, no metadata). Limit 19, threat-model §4, architecture §5 and YGG1 §4.1 now say the floor is per device and never lowered by the server, and when a reader has none. Tests: `apps/web/src/data/sync.test.ts` (an older revision after `sync-expired`, and after a tombstone, is `rejected`), `data/projectIndex.test.ts` › "keeps revision floors across a clear, tombstones and the index cache (G2-M4)", `crypto/trust.test.ts` › "keeps the index's revision floors, and nothing else of it".
- **Round 1 (R1):** holds as documented; annotations had no floor (R1-L9), fixed per session in R1 batch 4 (PR #111, [g2-review-1.md](g2-review-1.md)).

### G2-M5 — Resuming an export grants keys to the server's choice of worker and destination, and `grantKeys` does not require an export worker

- **Location:**
  - `apps/web/src/export/NewExport.tsx:839-881` (`pendingRow` is the server's row; the device draft keeps only `pending: id`, `export/form.ts:42`)
  - `apps/web/src/export/create.ts:240-253` (`postInputs(projectId, draft.worker, …)`, `draft.destination`)
  - `apps/web/src/crypto/service.ts:1819-1829` (`grantKeys` checks `processorOf(state, id, "per-job")` only; compare `sealExportParameters` at `:1859-1862`)
- **Impact:** on resume, the server can redirect the grants to the bundled worker (which the operator runs) without the disclosure the admin confirmed, or to any active per-job processor, and can change the destination.
- **Fix:**
  - Keep `{worker, destination, protect}` in the encrypted device draft and refuse to resume on a mismatch.
  - Add an export-only grant RPC (or a parameter) requiring `entryId === "export"`.
  - Together with G2-H2, have the worker refuse a destination other than the sealed one.
- **Scope:** code.
- **Resolution:** **Fixed in batch 2** (PR #102). The device draft keeps `{id, worker, destination, protect}` (`PendingExport`, `export/form.ts`), recorded before the draft is posted; `resumeExport` refuses a server draft naming another export, worker or destination (`DraftMismatch`) before anything is granted, and uses the kept values. Export grants go through `grantExportKeys`, which requires the registration's entry `export`; `grantKeys` and `sealJobParameters` refuse export workers. With G2-H2 the worker refuses a destination other than the sealed one. Tests: `apps/web/src/export/export.test.ts` › "resumes nothing on a draft whose worker or destination the server changed (G2-M5)" and "reads a stored draft leniently…"; `crypto/processors.test.ts` › "seals export parameters and grants bound to the export, for its worker only" (the refusals).

### G2-M6 — The processor SDK (export worker included) never checks the served manifest against the signed log

- **Location:**
  - `sdk/python-processor/src/yggdrasil_processor/runner.py:122-129` (`manifest` is `raw["manifest"]["document"]`, unchecked)
  - `trust.py:190-233` (`check_context` checks registration and epoch only)
  - `export/worker.py:606-624` (`load_manifests` checks only the version number)
  - `crypto.py` (`replay_log` computes `manifest = (version, sha256)`, but nothing compares it)
- **Impact:** the operator can swap task configs, option, label and level names and form fields that processors and the export worker act on. Exported tables and the dataset card then mislabel answers, and outputs bind to the wrong task semantics, even for an anchored institution worker. Contradicts threat model §1 ("integrity of … manifests … processors replay it against a trust anchor").
- **Fix:**
  - Serve the manifest's exact bytes and check `sha256(bytes)` against the replayed `manifest` record.
  - Keep each version's hash during replay, and check older versions the same way.
- **Scope:** code (SDK and possibly the processor API to serve the bytes), docs.
- **Resolution:** **Fixed in batch 5** (PR #105). The processor context's `manifest` and the export worker's manifest-version route serve the exact `text` (contracts 1.3.0, optional field the reference server always sends). `replay_log` keeps every version's hash (`LogState.manifests`); `check_context` requires the context's version to be the log's latest and `check_manifest` (`trust.py`) the SHA-256 of `text` to be that version's record, refusing a missing text, and returns the document parsed from it (the served `document` is ignored). The runner reads a context older than the log once more (a publication between the reads). The export worker checks every older version it archives the same way (`load_manifests`), syncing the log again for a version newer than its last sync. The web app's members read the manifest from `GET …/manifests/{version}` without this check (not in this finding's scope; G2-M7, fixed in batch 6). Tests: `sdk/python-processor/tests/test_runner.py::test_the_manifest_is_checked_against_the_log` (swapped text, missing text, an older or an unlogged version as current; a swapped `document` with the real text is ignored), `::test_a_manifest_published_between_the_reads`; `tests/test_export.py::test_manifests_are_checked_against_the_log` (a swapped older version fails the export before any upload); `apps/api/tests/test_processors.py` and `test_export_worker.py` (the served text hashes to the record).

### G2-M7 — Members' browsers never check the served manifest against the signed log

- **Found:** in batch 5 (PR #105), while fixing G2-M6.
- **Location:** `apps/web/src/wizard/setup.ts` (`manifestQuery`: the text of `GET /v1/projects/{id}/manifests/{version}`, unchecked), read by `projects/manifest.ts` (`usePublishedManifest`: annotation tasks, forms, labels), `pages/Upload.tsx`, `pages/ProjectSetup.tsx` and `export/NewExport.tsx`. The version comes from the server's project row; the response's `sha256` is the server's own claim.
- **Impact:** the same as G2-M6, for members: the operator can serve another manifest text (task configs, option, label and level names, form fields and the other settings it carries) or an older version, and members annotate, upload and export under it. Answers then mean something else than the admin published; the log's `manifest` record, which the browser already replays, was never compared.
- **Fix:** hash the served text and compare it with the replayed log's `manifest` record; refuse a version older than the log's latest.
- **Scope:** code.
- **Resolution:** **Fixed in batch 6** (PR #106). The crypto worker's `checkManifest(projectId, version, text)` (`crypto/service.ts`) requires the verified log's latest `manifest` record to name that version and the SHA-256 of the text's UTF-8 bytes; another text, an older version (a rollback, or a stale project row) or a log without one is `manifest-mismatch`, and a version newer than the replayed log is `log-behind`. `manifestQuery` reads the manifest only through it, syncing the log once on `log-behind`, so every caller works from the verified exact text (the route serves no separate document; names and guidelines are opened from that text). The SHA-256 the server sends is ignored. The dev scripts (`scripts/seed.ts`, `processor.ts`) read manifests as their own admin and are out of scope. Test: `apps/web/src/crypto/data.test.ts` › "served manifests (G2-M7)" (a swapped text, a re-serialised one, an older version with its real text, versions the log has not reached).

### G2-L1 — `encryptChunks` is a fixed-nonce encryption oracle

- **Location:** `apps/web/src/crypto/service.ts:1448-1462`, `apps/web/src/crypto/data.ts:397-421`, `packages/crypto/src/asset.ts:297-311`.
- **Evidence:** the RPC takes any `header` bytes, asset ref and plaintext from the page and seals them under the derived key with the header's nonce prefix (deterministic per index). The honest uploader keeps header and plaintext together (`upload/sealing.ts:93-118`, and dropped batches go again under new IDs), so this is not exploitable by the honest page.
- **Impact:** the RPC itself enforces nothing. Script in the page (or a future page bug, for example re-reading a changed file under a kept header) gets XChaCha20 nonce reuse. That means keystream recovery, and Poly1305 key reuse, which allows forgery of chunks of any member-written asset ID, including existing ones. It goes beyond "ask the worker for what the page may ask" (limit 8): the result is forged content under an existing member asset ID.
- **Fix:**
  - The worker should only accept headers it created in `sealAsset` for that asset ID in this session.
  - It should keep a per-chunk plaintext hash computed in `containerDigest`, and refuse a chunk whose plaintext differs.
- **Scope:** code.
- **Resolution:** **Fixed in batch 6** (PR #106). The page never names a header any more. The worker's `sealAsset` makes the header (fresh random nonce prefix), keeps it with the SHA-256 of each chunk's plaintext under a per-seal handle it returns, and `encryptChunks(projectId, handle, first, plaintext)` seals only under that header, refusing (`invalid-argument`) an unknown handle, a run past the last chunk or cut short, and any chunk whose plaintext hash differs, before encrypting anything (`crypto/data.ts`, `service.ts`). Re-sealing the same range gives the same bytes, so retried and multipart PUTs keep working; sealing the same asset ID again (a retried mask upload) gets a new header and handle. Handles are dropped on lock and by `releaseAsset` once the upload client has the asset complete (`UploadSource.release`). Tests: `apps/web/src/crypto/data.test.ts` › "seals only the plaintext it sealed, under its own header (G2-L1)" (another plaintext under a kept handle, an unknown handle, a released one), "seals a container whose ranges re-encrypt to the declared bytes", "seals an empty asset and refuses runs that do not end on a chunk"; `upload/sealing.test.ts`.

### G2-L2 — "My annotation" lookup does not check target or task

- **Location:** `apps/web/src/annotate/api.ts:117-130` (`fetchMine`); similar in `apps/web/src/annotate/backend.ts:144-151`.
- **Evidence:** `rows.find(...)` filters on deletion and the actor only. The row's target and task are not compared with the slot's.
- **Impact:** the server can load the user's own annotation from another target or task into this slot. It opens, because it is bound to its true target, and the user may re-submit it here.
- **Fix:** filter on `row.target.kind/id` and the task ref.
- **Scope:** code.
- **Resolution:** **Fixed in batch 3** (PR #103). `isMine` (`annotate/api.ts`) also requires the row's target kind and ID and its task ID to be the slot's; `fetchMine` and the shape branch of the backend's `fetchMine` (`annotate/backend.ts`) both use it, and `fetchAnnotation` refuses an answer for another annotation ID (`SubstitutedRow`). A row whose columns match opens only if its payload is bound to them. Test: `apps/web/src/data/verify.test.ts` › "my annotation (G2-L2)".

### G2-L3 — `job-parameters` are not bound to their job

- **Location:** `apps/web/src/crypto/processors.ts:93-118`, `specs/ygg1/README.md:204-215` (§4.2, a version 1 object bound only to its own ID).
- **Impact:** the server can attach an earlier job's parameters (same project and epoch, and a grant to the same processor) to another job. The members' HMAC check passes, because they open the swapped parameters. Not in the limits.
- **Fix:** make `job-parameters` context-bound (v2, context `projectId ‖ jobId`, with the job ID chosen by the client), or document it as a limit.
- **Scope:** spec (or docs-only, if accepted as a limit).
- **Resolution:** **Format fixed in batch 1** (YGG1 1.2, §4.2: `bound-job-parameters`, context `projectId ‖ jobId`; client-chosen job IDs, `id` of `processor/api/job-create-request-v1`; PR #101). Tests: `sdk/python-processor/tests/test_crypto_v11.py::test_parameters_bound_to_their_job_and_export`; vectors `bound-job-parameters`, `job-parameters-of-another-job`, `job-parameters-version-1` in `small-objects-v2.json`; `apps/api/tests/test_processors.py::test_client_chosen_job_id`. **Adopted in batch 2** (PR #102): the web app picks the job ID, sends it as the job's `id` and seals `bound-job-parameters` (`sealJobParameters`, `processors/api.ts`); members open them with the job's ID and show a pre-1.2 `job-parameters` object as not bound to the job; the SDK runner opens only `bound-job-parameters` of its lease's job (`runner.py`); `scripts/processor.ts` and the E2E helper likewise. Tests: `sdk/python-processor/tests/test_runner.py::test_parameters_of_another_job_are_refused` (the attack: another job's parameters, and a version 1 object); `apps/web/src/crypto/processors.test.ts` › "binds job parameters to their job: another job's do not open (G2-L3)"; `apps/api/tests/test_processor_sdk.py` (the real stack).
- **Reopened by the G2 review, round 1** ([g2-review-1.md](g2-review-1.md), finding R1-M3): another job's parameters are refused, but the server can seal new parameters for the real job ID under a key of its own, and `parametersHash` is an unsigned plaintext column. Fixed by the job statements of YGG1 1.3 (R1-M3, PRs #108 and #109).

### G2-L4 — An institution worker keeps plaintext after failed or cancelled `worker`-destination exports

- **Location:**
  - `sdk/python-processor/src/yggdrasil_processor/export/worker.py:1626-1648` (only the `StopExport` path calls `open_sink.abort()`; the generic `except Exception` path leaves `part-N.zip.partial` and finished parts)
  - `apps/api/src/ygg_api/exports/archive.py:483-493` (`list_purges` lists only EXPIRED and REVOKED)
- **Impact:** de-identified plaintext stays on the institution's disk, unconfirmed and never purged. Limit 16 implies cleanup is at least requested.
- **Fix:**
  - Abort the sink and remove `output/<export_id>` on every failure.
  - Include FAILED and CANCELLED `worker` exports in `/purges`.
- **Scope:** code.
- **Resolution:** **Fixed in batch 5** (PR #105). The worker deletes `output/<export_id>` when an export fails or is cancelled (every path but success, an abandoned lease, which the next lease rewrites from scratch and whose completion may have reached the server, and a lost lease, which another replica sharing the directory may now hold). `GET …/exports/purges` lists `worker` exports that failed or were cancelled after a lease (reasons `failed`, `cancelled`; contracts 1.3.0), and `:purged` confirms any ended export, so a worker that stopped mid-export deletes its partials later. Tests: `sdk/python-processor/tests/test_export.py::test_a_failed_worker_export_leaves_no_plaintext`, `::test_a_cancelled_worker_export_leaves_no_plaintext`, `::test_failed_and_cancelled_worker_exports_are_purged`; `apps/api/tests/test_export_links.py::test_failed_and_cancelled_worker_exports_are_purged`.

### G2-L5 — An email-code session can delete the account's passkeys

- **Location:** `apps/api/src/ygg_api/auth/passkeys.py:244-257` (`DELETE /v1/me/passkeys/{id}` takes `CurrentAuth`).
- **Impact:**
  - A mailbox thief can remove the victim's WebAuthn credentials and end the sessions they opened.
  - Key slots are untouched, so the identity is not lost. The impact is availability: the passkey sign-in path is gone, and the slot's credential may no longer be offered.
  - Threat model §4 says the mailbox "cannot replace or wipe" the keys. True, but passkeys are wipeable.
- **Fix:** once an account has a passkey, require a passkey-backed session (or a signed request, as in §11.5) to delete one.
- **Scope:** code and docs. Medium confidence on user-visible impact.
- **Resolution:** **Fixed in batch 7** (PR #107). Deleting a passkey (`DELETE /v1/me/passkeys/{id}`) needs a session opened with a passkey: the one being deleted, or, while any of the account's passkeys holds a `passkey-prf` key slot, one of those (`_removable` in `auth/passkeys.py`); otherwise 403 `passkey-session-required`. A plain passkey session would not do: the mailbox can register a passkey and sign in with it, but only a change signed by the identity adds a slot (YGG1 §11.5), so a mailbox alone deletes only the passkey it added. Accounts whose passkeys unlock nothing keep the mailbox as their strongest factor (threat model §4). The passkey list says which passkeys this session may delete (`removable`); the Passkeys page shows Delete only for those and explains why. Registration still takes any session, so the superadmin bootstrap and recovery (a lost passkey's slot removed on the Security page with the recovery code, then the passkey; or a superadmin's "Remove passkey") work as before. The authorization sweep has a new gate, `PASSKEY_SESSION`. Tests: `apps/api/tests/test_auth_passkeys.py::test_an_email_code_session_cannot_delete_passkeys` (the attack: an email-code session, and a passkey the mailbox registered, refused for the account's passkeys), `::test_without_unlocking_passkeys_any_passkey_session_deletes`, `::test_passkeys_can_be_deleted_only_by_their_owner`; `test_authz_sweep.py` (`me_delete_passkey`); `apps/web/e2e/passkeys.spec.ts` › "delete a passkey".
- **Reopened by the G2 review, round 1** ([g2-review-1.md](g2-review-1.md), finding R1-L4): a dangling `passkey-prf` slot's credential ID can be registered again from an email-code session, and that passkey then counts as unlocking. Fixed in R1 batch 5 (PR #112): the server refuses to register a credential ID that any key slot names, kept bundles included (`apps/api/tests/test_auth_passkeys.py::test_a_slots_credential_id_cannot_be_registered_again`).

### G2-L6 — Undocumented first-contact situations

- **Location:**
  - `sdk/python-processor/src/yggdrasil_processor/runner.py:384-399` and `export/worker.py` (open `entity-meta` with no `min_revision`; processors keep no revision state)
  - `apps/web/src/crypto/trust.ts` `read()` (entries of another identity are dropped)
  - threat-model limit 3
- **Impact:**
  - Processors and export workers are at first contact for every row's revision on every job, so the server can feed them rolled-back metadata.
  - An operator-run `reset-identity` (the user then gets new keys) makes every project a first contact for that user.
  - Neither is stated.
- **Fix:** state both in limit 3. Optionally, have the SDK persist a revision floor per project next to its pin.
- **Scope:** docs (code optional).
- **Resolution:** **Documented in batches 5 and 8** (PRs #105, #107). Batch 5 kept the SDK without a revision floor: its only persisted state is the optional trust pin (not kept when an anchored processor's state directory is read-only), a floor would be one entry per row across jobs running at once, and a lost file would undo it silently; the processor SDK README states it. Batch 8 states both situations in threat-model limit 3 (and limit 19, reviewer question 3), YGG1 §14.4, architecture §16 and the `reset-identity` help: processors and export workers see every row's revision for the first time on every job and export, and an identity reset makes every project a first contact again for that account, until it compares a project safety code. Docs only; no test.

### G2-I1 — The parameters-hash HMAC reuses the AEAD key (reviewer Q13)

- **Location:** `packages/crypto/src/parameters.ts:19-21`, `crypto.py` `parameters_hash`.
- No practical interaction is known between XChaCha20-Poly1305 and HMAC-SHA256 under one key, and the domain string separates the inputs. Acceptable as is.
- At the next format version, derive `K_h = HKDF(K, "YGG1 parameters-hash")`.
- **Scope:** spec (next version), no action now.
- **Resolution:** **Noted in batch 1** (YGG1 1.2 §4.2, PR #101): kept for 1.2; the next format version that changes the parameters derives `K_h`.

### G2-I2 — A removal without its rotation is locally detectable but not checked

- **Location:** `packages/crypto/src/log.ts:164-173`, `apps/api/src/ygg_api/projects/members.py:435-477`.
- The server requires the rotation, but a malicious server can append the signed `removal` and drop the `epoch` record. Clients keep writing under the epoch the removed member holds.
- Clients can see this in their own replay. Have a client refuse to seal new data while the last removal of a key-holding member, or of a full-project processor, is not followed by an `epoch` record. This narrows limit 17 (a server that withholds both records is still limit 4).
- **Scope:** code (optionally a SHOULD in YGG1 §12.5), docs.
- **Resolution:** **Noted in batch 1** (YGG1 1.2 §12.5, PR #101: a client SHOULD NOT seal under the current epoch while a removal waits for its rotation). **Fixed in batch 2** (PR #102): `pendingRotation` (`apps/web/src/crypto/keyChanges.ts`) over the replayed key changes; `sealSmall`, `sealAsset`, `sealJobParameters` and `sealExportParameters` refuse with `rotation-pending`, which the page explains. Limit 17 and §4 of the threat model say what it narrows. Test: `apps/web/src/crypto/members.test.ts` › "seals nothing new while a removal waits for its rotation (G2-I2)".
- **Reopened by the G2 review, round 1** ([g2-review-1.md](g2-review-1.md), finding R1-M2): `keyChanges` labelled a removal from the final state, so a server-chosen user ID equal to an invitation or processor ID hid a member's removal from `pendingRotation`. Fixed by YGG1 1.3's one ID namespace per log and per-record labels (R1-M2, PR #108).

### G2-I3 — Output signatures do not bind a derived asset to its job or target

- **Location:** `specs/ygg1/README.md:270-288`, `runner.py:575-605`.
- The signature covers the asset ID, header and sealed key. The asset's `target` and series are plaintext, and derived assets carry no bound `enc_meta`. This is safe as long as clients reach derived assets only through verified payloads that name them, which is the case for grant scope and export.
- Say this explicitly in §6.2 and limit 19, so no future view lists derived assets by their plaintext parent.
- **Scope:** docs.
- **Resolution:** **Documented in batch 8** (PR #107): a note in YGG1 §6.2 (a reader MUST reach a derived asset only through a verified payload that names it, never by its plaintext job, target or series), threat-model limit 19 and reviewer question 12, and architecture §16. Re-checked: job grant scope, export scope and the mask loader (`annotate/labelmaps.ts`, rows by the IDs a verified payload names) already follow it. Docs only; no test.

### G2-I4 — `restore-keys` revives old bundle-update signatures

- **Location:** `apps/api/src/ygg_api/admin.py:152-158`, YGG1 §11.5.
- After an operator restores an earlier key state, a previously signed update from that state verifies again.
- Impact is low: it re-applies a change the user signed. It is an operator capability already covered by limit 22's spirit. Mention it in §11.5.
- **Scope:** docs.
- **Resolution:** **Documented in batch 8** (PR #107): a note in YGG1 §11.5 (a restore or a database rollback makes updates signed from the restored keys verify again; the reference server audits each restore), threat-model limit 23 and reviewer question 5, architecture §4 (key slots) and §16, and the `ygg-admin restore-keys` help. Docs only; no test.

---

## Internal review resolutions (spot-check)

**Confirmed in code:**
- **H1:** presign forces octet-stream and attachment; Caddy's storage host adds the sandbox CSP; the RP-ID host check; `__Host-` cookies.
  - Residual, documented: the direct-S3 mode loses the CSP.
- **H2 for job processors:**
  - The anchor is required and `--tofu` is explicit only.
  - Only bound purposes are opened in Python (`runner.py:320-366`, `export/worker.py:322-341`).
  - The web app never seals to a processor with an unbound purpose.
  - The root is the client's pinned one.
  - Residuals for export workers: G2-H2 and G2-M5.
- **M1:** `put_keys` locks the row and verifies `verify_bundle_update` against what is stored (`auth/keys.py:275-319`). No other writer except reset-identity and restore-keys. See G2-I4 and G2-L5 for adjacent items.
- **M2:** the server refuses `sealed` for member kinds (`data/rows.py:74-87`, `annotations/routes.py:306`). Readers use `checkKeyMode` and v2 contexts.
  - Gaps in how readers build the context: G2-M3, G2-M4, G2-L2.
- **M6:** single PUTs are signed with length and SHA-256. Multipart parts are signed with length only, and completion re-hashes and deletes on a mismatch. Holds, only later than for single PUTs.
- **M7, M9, M10, L22:** confirmed.
- **L18:** unreadable trust entries alert, and the review requires a safety code (`service.ts:832-843`).
- **L20:** the HMAC is checked by members (`processors.ts:139-158`).

**Not holding:**
- **M3:** see G2-M1 (and G2-M2 for export). Fixed in batch 3 (PR #103); the internal review's M3 resolution points there.

---

## Fix batches (one PR each)

1. **YGG1 1.2 / contracts 1.3.0 (spec change):**
   - G2-H1: project safety code bound to the root, with vectors.
   - G2-H2: `export-parameters` bound to the export ID and carrying the destination, and/or an export-bound grant purpose, with vectors.
   - G2-L3: context-bound `job-parameters`.
   - G2-I1 and G2-I2 notes in the text.
   - Touches `specs/ygg1/README.md`, `specs/export/parameters-v1`, `packages/crypto`, `crypto.py` and the vectors.
2. **Adopt batch 1 in the web app and SDK:**
   - The reset, review and Projects safety codes (G2-H1).
   - The export worker checks the lease's export ID and destination against the sealed parameters (G2-H2).
   - Export resume pinned to the draft, plus an export-only grant RPC (G2-M5).
   - Job parameters bound to the job (G2-L3).
   - Fix YGG1 §14.4, limits 3 and 15.
3. **Web verification of server IDs and parents:** G2-M1 (`processors/inputs.ts`), G2-M2 (`export/inputs.ts`), G2-M3 (`data/assets.ts`), G2-L2 (`annotate/api.ts`, `annotate/backend.ts`).
4. **Revision floor:** G2-M4 (`data/sync.ts`, `data/projectIndex.ts`, index-cache format).
5. **SDK and export worker integrity and cleanup:**
   - G2-M6: manifest hash check (SDK, plus processor and export API to serve exact bytes).
   - G2-L4: abort and remove on failure; purges for failed and cancelled exports (`export/worker.py`, `exports/archive.py`).
   - Optional revision floor for G2-L6.
6. **Crypto worker hardening:** G2-L1 (`service.ts` `sealAsset` and `encryptChunks`, `data.ts`), and G2-M7 (the web app's manifest check, found in batch 5).
7. **Auth:** G2-L5 (`auth/passkeys.py`, and the web Security page if a passkey step-up is added).
8. **Docs:** G2-L6, G2-I3, G2-I4, and the threat-model and limits wording for the above (`threat-model.md`, `docs/architecture.md` §16, YGG1 §6.2, §11.5).

## Tracking and resolution

| Finding | Batch | Resolution |
| --- | --- | --- |
| G2-H1 | 1 (format), 2 | Fixed (YGG1 1.2 §15.1, PR #101; adopted in batch 2, PR #102); the reset built on it **qualified** by R1-M1 ([g2-review-1.md](g2-review-1.md)), fixed in PR #110 |
| G2-H2 | 1 (format), 2 | Fixed (YGG1 1.2 §4.3, §6.1, PR #101; adopted in batch 2, PR #102); **reopened** by R1-H1 ([g2-review-1.md](g2-review-1.md)), fixed by YGG1 1.3 (PR #108) |
| G2-M1 | 3 | Fixed (batch 3, PR #103; `apps/web/src/data/verify.test.ts`) |
| G2-M2 | 3 | Fixed (batch 3, PR #103; `apps/web/src/data/verify.test.ts`) |
| G2-M3 | 3 | Fixed (batch 3, PR #103; `apps/web/src/data/verify.test.ts`) |
| G2-M4 | 4 | Fixed (batch 4, PR #104; `apps/web/src/data/sync.test.ts`, `projectIndex.test.ts`, `crypto/trust.test.ts`) |
| G2-M5 | 2 | Fixed (batch 2, PR #102) |
| G2-M6 | 5 | Fixed (batch 5, PR #105; `sdk/python-processor/tests/test_runner.py`, `test_export.py`) |
| G2-M7 | 6 | Fixed (batch 6, PR #106; `apps/web/src/crypto/data.test.ts`) |
| G2-L1 | 6 | Fixed (batch 6, PR #106; `apps/web/src/crypto/data.test.ts`, `upload/sealing.test.ts`) |
| G2-L2 | 3 | Fixed (batch 3, PR #103; `apps/web/src/data/verify.test.ts`) |
| G2-L3 | 1 (format), 2 | Fixed (YGG1 1.2 §4.2, PR #101; adopted in batch 2, PR #102); **reopened** by R1-M3 ([g2-review-1.md](g2-review-1.md)), fixed by YGG1 1.3 (PRs #108, #109); qualified by R2-M1 ([g2-review-2.md](g2-review-2.md)), fixed in PR #113 |
| G2-L4 | 5 | Fixed (batch 5, PR #105; `sdk/python-processor/tests/test_export.py`, `apps/api/tests/test_export_links.py`) |
| G2-L5 | 7 | Fixed (batch 7, PR #107; `apps/api/tests/test_auth_passkeys.py`, `test_authz_sweep.py`, `e2e/passkeys.spec.ts`); **reopened** by R1-L4 ([g2-review-1.md](g2-review-1.md)), fixed in PR #112 |
| G2-L6 | 8 (5) | Documented (SDK README, PR #105; limit 3, YGG1 §14.4, PR #107) |
| G2-I1 | 1 | Noted in YGG1 1.2 §4.2 (PR #101) |
| G2-I2 | 1 (note), 2 | Noted in YGG1 1.2 §12.5 (PR #101); fixed in batch 2 (PR #102); **reopened** by R1-M2 ([g2-review-1.md](g2-review-1.md)), fixed by YGG1 1.3 (PR #108) |
| G2-I3 | 8 | Documented (YGG1 §6.2, limit 19, PR #107) |
| G2-I4 | 8 | Documented (YGG1 §11.5, limit 23, PR #107) |
