# Yggdrasil 4: G2 cryptography review, round 1

The first round (R1) of the G2 cryptography review of the package in [README.md](README.md), and how each of its findings is handled. It follows the [cryptography review before G2](g2-pre-review-2026-10.md), whose resolutions it re-checked (Part A), and adds 24 findings of its own.

- **Revision:** `main` @ `cae5472` (`cae54722a73227a30ff1ae4a8ef39e61127bfddf`, the merge of PR #107, which closed the pre-review). Line numbers in the findings refer to it.
- **Date:** 10 October 2026.
- **Mode:** read-only, with attack scripts and tests run outside the repository. Each finding names its evidence; the reviewer's scripts are not in the repository, and the regression test that replaces each one is named in its *Resolution* line.
- **Tests run at the revision, all passing:** `pnpm --filter @yggdrasil/crypto test` (366), `uv run pytest sdk/python-processor/tests` (524 passed, 1 skipped by design), the live interop check with `YGG_REQUIRE_INTEROP=1` (2), the web app's unit tests (477 passed, 1 skipped). A differential test of record decoding and log replay between TypeScript and Python (6000 mutated records, 600 random logs) found 0 mismatches.
- **Severity:** H (high), M (medium), L (low), I (informational). Each finding's *Scope* says whether its fix needs a YGG1 change (and so a contracts release, `specs/README.md`) or code and docs only.
- **Resolution:** each finding has a *Resolution* line, and the table at the end sums them up. The fixes came in batches (*Fix batches*, below), PRs #108 to #111 and PR #112; every finding is fixed or documented. The verification round ([g2-review-2.md](g2-review-2.md)) qualified R1-M3, R1-L2 and R1-L5 (R2-M1, R2-L1, R2-L2).

**Count by severity:**

| Severity | Findings |
| --- | --- |
| High | 1 |
| Medium | 4 |
| Low | 12 |
| Info | 7 |

## Verdict

G2 could not pass at `cae5472`. The blocker is R1-H1: the fix of G2-H2 binds an export's grants and parameters to the export, but binding is not authentication, and the server could still send an institution's `worker` export to `host` with parameters of its own. R1-M1 to R1-M3 contradict claims of the package, and R1-M4 is an over-grant in code. The primitives and both implementations are sound and faithful to the format. What remained was authenticating intent and identity: who asked for an export, a job or a removal, and which ID means what. R1-H1, R1-M2 and R1-M3 need YGG1 1.3; once they are fixed, the design of the export and job statements is to be re-reviewed.

## Part A: the pre-review's resolutions, re-checked

| Finding | Verdict | Evidence |
| --- | --- | --- |
| G2-H1 | Holds for the forgery it fixed; the trust reset built on it does not (R1-M1) | `projectSafetyCode` is used for every comparison within a project (`apps/web/src/crypto/service.ts:895-899`, `944`, `955`, `1036-1042`, `1736-1748`); the identity-only code is unused. The code binds the genesis record, not the history after it. |
| G2-H2 | **Does not hold** for the destination (R1-H1) | `sdk/python-processor/src/yggdrasil_processor/export/worker.py:325-372`: the parameters' key arrives through `export-key-grant`, HPKE base mode, which anyone can seal; the grants are not bound to the destination. Replaying an export under a new ID is still refused. |
| G2-M1 | Holds; a nearby gap is R1-M4 | `apps/web/src/data/verify.ts:50-93`; `apps/web/src/processors/inputs.ts:221-231`, `239`, `280-296`, `333-341` |
| G2-M2 | Holds; a nearby gap is R1-L7 | `apps/web/src/export/inputs.ts:263-300`, `314`, `333-368` |
| G2-M3 | Holds | `apps/web/src/data/assets.ts:437`, `445`; every other caller of `openRows` checked |
| G2-M4 | Holds as documented | `apps/web/src/data/projectIndex.ts:142-156`, `186-188`, `236-238`, `336-351`; `apps/web/src/crypto/service.ts:1667-1700`. Annotations have no floor (R1-L9). |
| G2-M5 | Holds (moot for the destination because of R1-H1) | `apps/web/src/export/create.ts:278-303`; `apps/web/src/crypto/service.ts:1979-1997`, `609-616`. The disclosure shown is the server's (R1-L1). |
| G2-M6 | Holds | `sdk/python-processor/src/yggdrasil_processor/trust.py:205-232`, `278-287`; `export/worker.py:604-624` |
| G2-M7 | Holds | `apps/web/src/crypto/service.ts:1810-1828`; `apps/web/src/wizard/setup.ts:116-138` |
| G2-L1 | Holds | `apps/web/src/crypto/service.ts:1536-1584`; `apps/web/src/crypto/data.ts:401-461`; a random 15-byte nonce prefix per seal (`packages/crypto/src/asset.ts:285-291`) |
| G2-L2 | Holds | `apps/web/src/annotate/api.ts:128-165`; `apps/web/src/annotate/backend.ts:145-153` |
| G2-L3 | **Partially** (R1-M3) | Another job's parameters are refused (`runner.py:360-388`), but the server can seal new parameters for the real job ID under a key of its own; `parametersHash` is an unsigned plaintext column. |
| G2-L4 | Holds | `export/worker.py:1624-1682`; the umask is R1-I1 |
| G2-L5 | **Does not fully hold** (R1-L4) | A dangling `passkey-prf` slot's credential ID can be registered again: `apps/api/src/ygg_api/auth/passkeys.py:193-230`, `260-289` |
| G2-L6 | Holds (documented) | |
| G2-I1 | Agreed | |
| G2-I2 | **Partially** (R1-M2) | `apps/web/src/crypto/keyChanges.ts:81-88` labels a removal from the final state; an ID collision hides a member's removal from `pendingRotation`. |
| G2-I3 | Holds | |
| G2-I4 | Holds, understated | An ordinary add-then-remove of a slot revives the old signature (R1-L6). |
| Internal review H1, H2, M1 to M10 (and L4, L7, L9, L12, L18 spot-checked) | All hold | A sweep of plaintext sinks in the sources and the built app found none. |

The pre-review's record ([g2-pre-review-2026-10.md](g2-pre-review-2026-10.md)) reopens G2-H2, G2-L3, G2-L5 and G2-I2, pointing here.

## Findings

### R1-H1 — Export parameters are bound but not authenticated: a `worker` export can be redirected to `host`

- **Location:** `sdk/python-processor/src/yggdrasil_processor/export/worker.py:325-372`, `1448-1453`; `specs/ygg1/README.md` §4.3 ("What it prevents") and §6.1 (export grants); `sdk/python-processor/src/yggdrasil_processor/export/export-worker.json:8` (`destinations` include `host` by default); `docs/security/threat-model.md` §4 and limit 15.
- **Attack:** the operator, with public data only (the project ID, the root and the worker's X25519 public key from the log), draws a key K′ of its own, seals `bound-export-parameters` under it for (project, the real export ID, `host`), grants K′ to the worker as `export-key-grant` for (root, export ID), and requeues the export with destination `host`. The institution's worker, anchored to the real root, opens the forged parameters and every real grant (bound to the export ID only) and uploads the plaintext zip to the host. The same forgery lets the server choose every parameter of a real export: names, texts, tasks, licence, card.
- **Fix:** an admin-signed export statement (export ID, destination, parameters ID, the hash of the parameters' ciphertext, epoch, days) that the worker verifies against the replayed log's admins. Minimum alternative: a grant purpose whose `info` ends with `H(root ‖ exportId ‖ destination)`. Interim: ship institution descriptors with `["worker"]` only.
- **Scope:** spec, SDK, web, docs.
- **Resolution:** **Fixed in batch 1** (PR #108). YGG1 1.3 §6.3: the admin's client signs a `"YGG1-EXPORT"` statement of the export ID, the worker's registration ID, the destination, the days and the parameters' ID, epoch and SHA-256 (`signExportStatement` in `packages/crypto/src/statement.ts`, `sign_export_statement` in `crypto.py`); §4.3 says what binding did not prevent. The crypto worker signs it with the parameters (`sealExportParameters`, `apps/web/src/crypto/service.ts`; `export/create.ts`), the reference server requires it, checks it is the caller's and an admin's, stores it (`exports.statement`, migration 0026; spec §4) and sends it in every lease (`export/api/lease-v1` `statement`); the export worker verifies it before it opens any key and fails an export without one (`check_statement`, `export/worker.py`); `scripts/export.ts` likewise. The SDK ships its descriptor with the `worker` destination only. Threat model §4 and limit 15. Tests: `sdk/python-processor/tests/test_export.py::test_forged_parameters_do_not_redirect_an_export` (the attack, with the admin's statement kept, dropped or signed by another key), `::test_an_export_needs_an_admins_statement`, `::test_a_replayed_export_fails_unread`; `apps/api/tests/test_export_worker.py::test_a_destination_changed_by_the_server_fails_unread` (the real stack); `apps/api/tests/test_exports.py::test_the_statement_must_name_the_export`; `apps/web/src/crypto/processors.test.ts` › "seals export parameters and grants bound to the export, for its worker only"; vectors `statements.json` in both languages (`packages/crypto/tests/statements.test.ts`, `sdk/python-processor/tests/test_crypto_statements.py`) and the live interop check. The statement does not list an export's inputs: the operator can still leave objects out or add objects of its own making, never read one it was not granted (limit 19).

### R1-M1 — A trust reset re-pins a rolled-back or same-root forked history

- **Location:** `apps/web/src/crypto/service.ts:1017-1063` (`reset` checks the admin and the code over the root, and ignores the pinned head); YGG1 §14.2 and §15.1 ("the same project history from its genesis"); `docs/security/threat-model.md` §4 ("only the admin's own history passes"); `apps/web/src/i18n/en.json:1274`.
- **Attack:** the server truncates the log before a `removal(X)` and the `epoch` record that follows it, which raises `rollback`. The admin's correct project safety code resets it: the member is back on epoch 1, X is a member again, and new data is sealed under epoch 1. Same-root forks are accepted too (the operator can obtain other admin-signed records by faking a compare-and-swap conflict).
- **Impact:** undoes removals, rotations and revocations the member had verified.
- **Fix:** refuse a code-based reset of a same-root rollback or fork unless the served log contains the pinned head, or have both sides compare the head too; correct the spec, the threat model and the UI text.
- **Scope:** spec, code, docs.
- **Resolution:** **Spec fixed in batch 1** (PR #108): YGG1 1.3 §14.2 ("What a code cannot check": a client MUST NOT clear a rollback or a same-root fork by comparing a code; only a log that contains the pinned head and continues from it clears it) and §15.1 (a code binds the genesis record, not the records since). **Fixed in the web app in batch 3** (PR #110): `reset` (`apps/web/src/crypto/service.ts`) refuses, before comparing any code, a history whose root is the pinned one (the replayed state's, or the pin kept after a 404) unless it contains the pinned head (same `seq` and record hash), with the new error `reset-rollback`; a history of another root still needs the matching project safety code, and one that extends the pinned head clears the alert. The reset dialog says what the code covers (the first record) and what it cannot clear, with its own message for `reset-rollback` (`projects/KeyNotice.tsx`); the Members page's code dialog, architecture §4.5 and §17 (project keys), threat model §4, limit 4 and the alert-reset entry, and the landing page's security page were reworded. Tests: `apps/web/src/crypto/trust.test.ts` › "never clears a rollback or a fork of the pinned root with a code (R1-M1)" (the reviewer's repros: a rollback before a removal and its rotation, and an admin-signed same-root fork, both refused with the right code; the whole history then clears it, epoch 2 and the removal kept), "keeps the pin of a project that went away: a rollback on return is no code's to clear", "re-pins another root only after a matching safety code; a mismatch keeps the block"; `apps/web/e2e/keys.spec.ts` › "a rewritten history stays blocked whatever the code; the whole history clears it".

### R1-M2 — Member, invitation and processor IDs share one namespace: a server-chosen user ID changes what a signed removal removes

- **Location:** `packages/crypto/src/log.ts:142-176`; `sdk/python-processor/src/yggdrasil_processor/crypto.py:1496-1534`; `apps/web/src/crypto/keyChanges.ts:68-88`; `apps/web/src/crypto/service.ts:487-498` (`recipientsOf`), `928-957` (`review`); YGG1 §14.1.
- **Attack:** the server mints an invitee's account with the ID of an existing processor or invitation, and the admin's client admits it automatically. (a) "Remove processor p" removes the member instead: the processor stays active and receives the next epoch's wrap. (b) "Revoke invitation i" removes the colliding member; the invitation stays pending, and the server completes it later with keys of its own, as an admin if the invitation was for one. (c) A member's removal is labelled a revocation, so G2-I2's `pendingRotation` stays silent. TypeScript and Python replays agree on all three.
- **Fix:** replay MUST reject IDs reused across kinds (or typed removals), with negative vectors; admins' clients refuse colliding candidates before signing; `keyChanges` classifies each record against the state before it.
- **Scope:** spec, both implementations, web.
- **Resolution:** **Fixed in batch 1** (PR #108). YGG1 1.3 §14.1: one ID namespace per log; replay rejects an invitation, a member admitted through an invitation, or a processor whose ID the log already used for another kind, a removed member's included (the state keeps `formerMembers`); both replayers (`replayLog`, `replay_log`), so the server, members and processors refuse such a log. The admin's client refuses a colliding candidate (`review` gives `unknown`, `apps/web/src/crypto/service.ts`); `keyChanges` reads each record against the state just before it; a state kept before 1.3 is replayed again from `seq` 1 (`cursorOf`, `continueLog`). Tests: `keys-log.json` negatives `invitation-id-of-member`, `-of-former-member`, `-of-processor`, `member-id-of-the-invitation`, `-of-another-invitation`, `-of-processor`, `processor-id-of-member`, `-of-former-member`, `-of-invitation` (`packages/crypto/tests/keys.test.ts`, `sdk/python-processor/tests/test_crypto_keys.py`); `packages/crypto/tests/statements.test.ts` › "a removed member may join again under their user ID, never as another kind"; `apps/web/src/crypto/members.test.ts` › "admits no account whose ID the log uses for an invitation or a processor (R1-M2)" and "names each removal by what its subject was before it (R1-M2)"; `apps/web/src/crypto/trust.test.ts` › "replays a state kept before YGG1 1.3 from seq 1 again".

### R1-M3 — Processors cannot authenticate who granted inputs and parameters: the server can make up whole jobs

- **Location:** `sdk/python-processor/src/yggdrasil_processor/runner.py:319-388`, `74` (`_MEMBER_KINDS` leaves out assets and annotations, against §2.3); YGG1 §6.2; threat-model limit 20.
- **Attack:** per job, the server makes grants and `bound-job-parameters` of its own under keys of its own; with full-project access, it lists a member-style asset whose key is `sealed` to the public `pk_e`. The runner processes the forged data and signs the results.
- **Impact:** genuine signatures on results computed from server-chosen pixels and parameters. `parametersHash` is unsigned, and a public constant for a job without parameters.
- **Fix:** a member-signed job statement the processor checks; the parameters' (or the statement's) hash in the §6.2 message; §2.3 enforced for every member-written kind. At least, restate limit 20.
- **Scope:** spec, SDK, web, docs.
- **Resolution:** **Fixed in batch 1** (format PR #108, adoption PR #109). YGG1 1.3 §6.3 `"YGG1-JOB"` statements (job ID, processor, targets, the parameters' ID, epoch and SHA-256, and the count and digest of the per-job grants) signed by the triggering member and verified by the processor before it opens any key; §6.2 output signatures version 2, whose message binds the statement's hash; §2.3 says a processor applies the key-mode table to its inputs. Implemented in both libraries with vectors (`statements.json`, version 2 entries of `output-signatures.json`) and the live interop check (PR #108). Adopted (PR #109): the crypto worker signs the statement of every job it creates (`signJobStatement`, `processors/api.ts`); the reference server requires it, checks it is the caller's and a member's and names the request (`invalid-statement`), stores it (migration 0027, spec §4) and sends it in leases, and stores each result's and derived asset's statement hash from its job (`statementHash`); the runner verifies the statement before it opens any key (`check_statement`, reading the log again once), signs version 2, applies the key modes by writer to every input kind (member-written source assets and annotations `derived`) and checks another processor's `sealed` output by the lease's `writtenBy` (`check_written_by`); the export worker signs its notes version 2 under the export statement; the web app, `scripts/processor.ts` and the E2E helper verify version 2 with the row's hash (log lines and failure details: their job's, then version 1). Limit 20 and §4 of the threat model. Tests: `sdk/python-processor/tests/test_runner.py::test_a_job_no_member_asked_for_is_refused` (the attack, twelve variants: no statement, an outsider's signature, forged inputs or parameters, other targets, another job's statement, per-job and full-project), `::test_a_processors_sealed_input_needs_its_signature`, `::test_every_output_is_signed` (version 2, refused as version 1 or under another statement); `apps/api/tests/test_processors.py::test_the_job_statement_must_name_the_job`; `apps/api/tests/test_processor_sdk.py` (the real stack: statements, version 2, the stored hashes); `apps/web/src/crypto/processors.test.ts` › "signs what the job asks, for a processor of the log, as a member (R1-M3)" and "binds lines to the job's statement, version 1 only as what it is (R1-M3)"; `apps/web/src/crypto/data.test.ts` › "binds a processor's payload to its job's statement (YGG1 1.3, R1-M3)". A job whose inputs change after it is queued fails and is triggered again. **Qualified by R2-M1** ([g2-review-2.md](g2-review-2.md)): the runner of this batch still opened a granted input under full-project access, whose statement covers no grants, so a server could run a member's genuine full-project job on inputs of its own; fixed in PR #113 (`object_key` refuses it; YGG1 §6.3 step 2 clarified).

### R1-M4 — A job's target level and modality come from the unverified descriptor document

- **Location:** `apps/web/src/processors/inputs.ts:236-254`; `apps/web/src/processors/trigger.ts:46-55`; `apps/web/src/processors/RunDialog.tsx:122-131`; `apps/web/src/processors/api.ts:56-58`, `248-257` (the check's cache key holds the bytes, not the document).
- **Attack:** once an honest check of a processor's descriptor is cached, the server serves the same bytes with a document of level `patient`; the on-upload trigger (no confirmation) then grants a per-job processor the whole patient.
- **Fix:** enforce the level and modalities of `verifiedDescriptor` in `jobInputs`; never decide anything from `descriptorDocument`.
- **Scope:** code.
- **Resolution:** **Fixed in batch 4** (PR #111). Everything a job decides comes from the descriptor the admin signed: `jobInputs` refuses a target of another level than its `inputs.level`, or a series target of a modality it does not list (`ProcessorTrustError` `target-refused`, `processors/inputs.ts`); the on-upload trigger reads each processor's `verifiedDescriptor` and takes its targets, `on-upload` trigger and default parameters from it, reporting a processor that does not check as failed (`processors/trigger.ts`); the run dialog offers only processors whose descriptor checks, with names, levels, modalities and parameters from the verified descriptor (`processors/RunDialog.tsx`); and `descriptorCheckQuery`'s key holds the served document as well as the bytes, so a document served later with the same bytes is checked again rather than taken from the cached verdict (`processors/api.ts`). `descriptorOf` only names a processor in lists. Architecture §4.6 ("Members check the served descriptor"), threat model §4. Tests: `apps/web/src/data/verify.test.ts` › "job targets come from the signed descriptor (R1-M4)" (the reviewer's three probes: a patient target of a series-level descriptor, a series of another modality, the same bytes with a `patient`-level document).

### R1-L1 — The export disclosure follows the server's `deployment` label

- **Location:** `apps/web/src/export/NewExport.tsx:229-233`, `671-673`, `788-790`; `apps/api/src/ygg_api/exports/workers.py:136-150`. The label is not in the signed record.
- **Impact:** a bundled registration the operator relabels `external` is shown as "run by your institution… This server never holds its keys".
- **Fix:** pin bundled-ness on the client (or word the external disclosure so it asserts nothing the client cannot know).
- **Scope:** code, docs.
- **Resolution:** **Fixed in batch 4** (PR #111). The web app pins which registration is the operator's from signed data: it ships the SHA-256 of every descriptor the hosting server's worker has run with (`BUNDLED_DESCRIPTORS`, `export/api.ts`; a test fails when the SDK's `export-worker-bundled.json` is not listed) and registers the hosting server's worker only with one of them (`bundledRegistration`, `not-bundled`), so the signed record's `descriptorSha256` says it is the operator's. A verified worker check carries `bundled`, and the export confirmation shows the bundled disclosure, and offers only the host's storage, when the server's label or that hash says so (`operatorRuns`, `export/NewExport.tsx`): the label can only add the warning. The other text no longer asserts what the client cannot know: "Export worker {name}, registered as run by your institution, decrypts this export. Its signed registration is not this server's worker." The server's label and `export.operator-visible` audit event are unchanged. Since batch 5 (PR #112) the Export page's list of workers labels a registration "This server's worker" by the same rule (`operatorRuns`, now in `export/api.ts`; `DeploymentBadge`, `export/WorkersPanel.tsx`), not by the server's label alone. Architecture §18, threat model §3 and limit 15. Tests: `apps/web/src/export/export.test.ts` › "who runs a worker (R1-L1)" (a bundled registration relabelled `external` still shows as the operator's; an institution's descriptor is refused by the bundled dialog); `apps/web/e2e/export.spec.ts` (the new text).

### R1-L2 — Outputs signed by a removed processor verify after its removal; §6.2's "removed" mark is missing

- **Location:** `packages/crypto/src/output.ts:137-144`; `apps/web/src/crypto/data.ts:69-90`; `apps/web/src/processors/names.tsx:52-64`.
- **Impact:** whoever keeps a removed processor's Ed25519 key (the usual reason to remove it), with the server's help, keeps adding proposals, masks and logs that members verify, indefinitely.
- **Fix:** refuse outputs whose epoch is later than the one current at the removal; mark outputs of removed processors.
- **Scope:** spec, code.
- **Resolution:** **Fixed in batch 1** (PRs #108 and #109): YGG1 1.3 §6.2 and §14.1 (replay records `removedEpoch`; readers MUST reject a removed processor's outputs of a later epoch); `verifyOutput`, `verify_output` and the web app's `outputVerifier` refuse them (`checkNotAfterRemoval`). A per-job processor's removal does not rotate, so its outputs of the epoch current at the removal still verify until the next rotation (§6.2), and only the mark tells them apart (**qualified by R2-L1**, [g2-review-2.md](g2-review-2.md): outputs sealed to the removal epoch keep verifying indefinitely, after any rotation and for either kind of access, since every epoch's public key stays public; YGG1 §6.2 and limit 24 say so since PR #113): since PR #109 a proposal's author reads "… (removed processor)" when the verified log removed the registration that signed it (`processors/names.tsx`). Tests: `output-signatures.json` negative `after-removal` (both languages); `apps/web/src/crypto/data.test.ts` › "refuses what a removed processor seals to an epoch after its removal (R1-L2)"; `apps/web/src/processors/processors.test.ts` (the mark).

### R1-L3 — A confirmed key change does not rotate the epoch

- **Location:** YGG1 §12.5, §14.3; `apps/web/src/crypto/service.ts:1843-1871`.
- **Impact:** after an identity reset made because the old keys were exposed, the old X25519 key still opens the current epoch's wrap and reads what is written until the next rotation.
- **Fix:** rotate on a confirmed key change, or document it and offer a rotation.
- **Scope:** spec or docs.
- **Resolution:** **Documented in batch 1** (PR #108): YGG1 1.3 §14.3 ("Key changes do not rotate"): only removals rotate; an admin's client that confirms a key change SHOULD offer to rotate at once and say why. **Offered in batch 3** (PR #110): once an admin confirms a key change (`key-change`), the Members page's dialog offers "Rotate project key" and says why (`pages/Members.tsx`); the worker signs the next epoch on the verified head with the chain entry and a wrap per recipient of the log (`rotateProjectKey`, `crypto/service.ts`; `rotateKey`, `projects/members.ts`, `POST …/epochs`). Threat model limit 5. Tests: `apps/web/src/crypto/members.test.ts` › "asks for the safety code when a member's keys change" (the rotation's wraps go to the log's members, the new keys included); `apps/web/e2e/members.spec.ts` › "a changed key waits for the admin to confirm the safety code" (offered, rotated, the member still decrypts).

### R1-L4 — G2-L5 bypass through a dangling `passkey-prf` slot's credential ID

- **Location:** `apps/api/src/ygg_api/auth/passkeys.py:193-230`, `260-289`; dangling slots come from `apps/web/src/pages/Passkeys.tsx:129-150` and `apps/api/src/ygg_api/instance/users.py:324-335`.
- **Attack:** with an email-code session, read a dangling slot's credential ID from `GET /v1/me/keys`, register a software credential with that ID, and delete every other passkey (availability only: it cannot unlock).
- **Fix:** refuse to register a credential ID any key slot holds, or bind slots to passkey rows.
- **Scope:** code.
- **Resolution:** **Fixed in batch 5** (PR #112). Slots name their passkey by credential ID, so the server refuses to register a credential under any ID a `passkey-prf` slot names, of any account's current bundle or of the bundles kept for `ygg-admin restore-keys` (`_named_by_a_slot`, `apps/api/src/ygg_api/auth/passkeys.py`; 409 `passkey-exists`): a slot that outlived its passkey can never be matched to a credential registered after it. Authenticators draw a new credential ID at each registration, so an honest one never meets the refusal. Dangling slots still arise (a passkey deleted while the keys are locked, or by a superadmin) and stay listed on the Security page until the user removes them; they unlock nothing and now match nothing. Threat model §4 ("Device or mailbox thief"). Tests: `apps/api/tests/test_auth_passkeys.py::test_a_slots_credential_id_cannot_be_registered_again` (the reviewer's repro: the dangling slot's credential ID read from `GET /v1/me/keys` is refused, and so is one named only by a kept bundle).

### R1-L5 — The "never seen" automatic wrap is keyed on server-minted account IDs and current members only

- **Location:** `apps/web/src/crypto/service.ts:843-858`, `928-957`.
- **Impact:** a known person (the same signed invitation email) under a fresh account ID is admitted without a safety code; so is a removed member re-invited, on a device that synced after the removal.
- **Fix:** keep the seen keys by the signed invitation email too, seeded from the replayed history; fix the wording.
- **Scope:** code, docs.
- **Resolution:** **Fixed in batch 3** (PR #110). The seen keys are kept by account and by the signed invitation email the keys were admitted under (lower-cased), seeded from each replayed history's admissions and key changes, removed members' included (`keysSeenIn`, `crypto/keyChanges.ts`; `noteSeenKeys`, `crypto/service.ts`); `review` asks for a code (`known-person`) when the invitation's email has keys on record, whatever the account ID, and counts keys seen under another email as `keys-of-another`. Admissions in the stored key-change history now carry the invitation email; a history kept before is replayed from `seq` 1 again (`historyCurrent`). Architecture §4.5 and §17, threat model §4. Tests: `apps/web/src/crypto/members.test.ts` › "knows a person by the signed invitation email, under any account ID (R1-L5)" (the reviewer's repro: server keys under Bob's account or a fresh one both need a code), "knows a removed member from the history, on a device that synced after (R1-L5)"; `apps/web/src/crypto/trust.test.ts` › "replays a history kept without invitation emails from seq 1 again (R1-L5)". **Qualified by R2-L2** ([g2-review-2.md](g2-review-2.md)): a project's founder has no signed email (the genesis record carries none), so a founder is known by account only, and invited elsewhere under a fresh account ID is still admitted without a code; documented in limit 3, threat model §4 and architecture §4.5 (PR #113).

### R1-L6 — Bundle-update signatures replay after an ordinary add-then-remove

- **Location:** `packages/crypto/src/bundleUpdate.ts:74-120`; `apps/api/src/ygg_api/auth/keys.py:36-37`.
- **Impact:** "Remove this device" does not hold against a colluding operator: the update that added the slot verifies again once the keys are back to that state, without any restore.
- **Fix:** generalise limits 22 and 23; optionally chain updates or rotate the bundle key.
- **Scope:** docs (spec optional).
- **Resolution:** **Documented in batch 6** (PR #112). Threat-model limit 22 now covers every removed slot (a replaced recovery code, a removed device, a deleted passkey's slot: the bundle key stays, so a copy of the old slot still opens the identity against the operator), limit 23 every return of the stored keys to an earlier state (a restore, a database rollback, and an ordinary add-then-remove, unaudited), limit 8 says "Remove this device" does not retire a lost device against the operator, and so does architecture §16 ("A trusted device"). YGG1 §11.5's note already says "only while the stored keys never return to an earlier state" without limiting it to restores, so the format text is unchanged. Chaining updates and re-sealing the identity under a new bundle key on removal are not implemented; both are named in the limits.

### R1-L7 — `sealed` derived assets are granted to jobs and exports without checking their output signature

- **Location:** `apps/web/src/export/inputs.ts:359-369`; `apps/web/src/processors/inputs.ts:221-231`; `apps/web/src/crypto/service.ts:807-819`.
- **Impact:** the server can replace a derived asset's sealed key and container, or relabel a member's mask `sealed` (which skips its series check); the admin then grants the server's key, and the export or job uses a forged mask under an authentic annotation.
- **Fix:** verify the §6.2 signature (the 37-byte header) before granting a `sealed` asset; refuse `sealed` when the writer is a member; mirror it in job scope.
- **Scope:** code, docs.
- **Resolution:** **Fixed in batch 4** (PR #111), in the crypto worker: `grantKeys` and `grantExportKeys` refuse a `sealed` object whose output signature this worker has not verified for exactly that ID, epoch and sealed key (`checkGrantable`, `authentication-failed`), and check again that its signer was not removed before the output's epoch (§6.2). The worker records what it verified when it opens a processor's payload (`openAnnotations`), decrypts a processor's asset, or checks assets' headers with the new `verifyOutputs` (the §6.2 signature over the sealed key and the container's 37-byte header, version 2 when the row states a statement hash). Job and export scope fetch a processor's derived asset's header and check it before granting (`checkOutputs`, `data/assets.ts`; `processors/inputs.ts`, `export/inputs.ts`), so a sealed key the server replaced, or a member's mask relabelled `sealed`, is left out with its error and never granted. Architecture §4.6, §4.7; threat model §4 and limit 19. Tests: `apps/web/src/crypto/processors.test.ts` › "seals input keys and parameters to the registered key of a per-job processor" (refused before verification, with a swapped sealed key or no signature; granted after); `apps/web/src/data/verify.test.ts` › "a member's mask relabelled sealed (R1-L7)" (job and export scope, and `grantExportKeys` directly).

### R1-L8 — Plaintext status, type, plugin and role columns steer grant scope within a target

- **Location:** `apps/web/src/processors/inputs.ts:145`, `263-265`, `301-328`; `apps/web/src/export/inputs.ts:163`, `313`.
- **Impact:** within a verified target or selection, the server picks which annotations (drafts, rejected ones, another task's type) and series a processor or export worker receives.
- **Fix:** check `type` against the task's type in the bound manifest version; document the rest in limit 19.
- **Scope:** code, docs.
- **Resolution:** **Fixed for `type`, documented for the rest, in batch 4** (PR #111). Job and export scope take an annotation only when its `type` column is the type the verified latest manifest gives the task its payload is bound to (`verifiedTaskTypes`, `projects/published.ts`, from `manifestQuery`, which checks the text against the log's `manifest` record; left out as `type-mismatch`); a task in use never changes type (manifest rule 6). `LogStatus` gains `manifestVersion`. Status, a series' modality, and an asset's role and state still steer what is granted within a verified target or selection: threat-model limit 19 now says so; binding status to the verdict is left for later. Architecture §4.6. Tests: `apps/web/src/data/verify.test.ts` › "type columns (R1-L8)" (the reviewer's probe: a `notes` draft relabelled as a submitted finding is not granted), `apps/web/src/export/export.test.ts` (matching with the verified types).

### R1-L9 — Annotation payloads have no revision floor

- **Location:** `apps/web/src/crypto/data.ts:239-299`; YGG1 §4.1 and threat-model §4 imply one.
- **Impact:** after a reader opened revision N, the server can serve revision N−1 and it opens (reviews, the author's own slot, job and export scope).
- **Fix:** keep a per-annotation floor, or say plainly that annotation revisions have none.
- **Scope:** code or docs.
- **Resolution:** **Fixed in batch 4** (PR #111), per session: the crypto worker keeps the highest revision of each annotation whose payload it opened and refuses a lower one (`rejected`; `openPayloads` in `crypto/data.ts`, `annotationFloors` in `crypto/service.ts`), which covers reviews, the author's own slot, and job and export scope. The floor lives while the keys are unlocked; it is not kept with the index cache (entity metadata's per-device floor, G2-M4), because annotations are not indexed: after a lock, a reload or on another device the first revision seen is accepted. YGG1 1.3 §4.1 ("What the binding gives") now says the check holds while a reader keeps the revision it saw and what the reference readers keep; threat model §4 and limit 19. Tests: `apps/web/src/data/verify.test.ts` › "annotation revisions (R1-L9)".

### R1-L10 — The export sweep matches archives by export ID only

- **Location:** `apps/api/src/ygg_api/exports/sweep.py:53`, `287-293`.
- **Impact:** with client-chosen export IDs, an admin of one database can make its sweep delete another database's archive in a shared bucket.
- **Fix:** match the project ID and the export ID.
- **Scope:** code.
- **Resolution:** **Fixed in batch 5** (PR #112). `reconcile` (`apps/api/src/ygg_api/exports/sweep.py`) reads the project ID and the export ID from each key (`exports/{project}/{export}/…`) and treats a key as this database's only when an export row has both: a key under another project's prefix with the ID of one of this database's purged exports is another database's, kept until it is older than any export can live. Threat model §4. Tests: `apps/api/tests/test_export_links.py::test_reconciliation_and_the_asset_sweeps` (an object and a multipart upload under another project with a purged export's ID survive the sweep, and go only once aged; the test fails on the old matching).

### R1-L11 — Draft-store kinds collide through server-chosen project IDs

- **Location:** last-byte masks in `apps/web/src/wizard/draft.ts`, `apps/web/src/upload/resume.ts:34-39`, `apps/web/src/export/form.ts:84-90`, `apps/web/src/wizard/basics.ts:71-77`, `apps/web/src/processors/keptDescriptors.ts:36-42`, under one type and key (`apps/web/src/crypto/drafts.ts:21-45`).
- **Impact:** local only: a Basics draft of a project whose ID the server chose overwrites another project's kept upload (its mapping included).
- **Fix:** keep each kind apart (a kind in the storage key and the type, or domain-separated IDs); say so in YGG1 §10.2.
- **Scope:** code, YGG1 §10.2 text.
- **Resolution:** **Spec text in batch 1** (PR #108): YGG1 1.3 §10.2 ("Kinds of drafts": each kind kept apart, never by altering an ID; readers check the kind). **Fixed in the web app in batch 3** (PR #110): the draft store takes a kind (`manifest`, `basics`, `upload`, `export-form`, `descriptors`) and the project ID (`loadDraft`, `saveDraft`, `deleteDraft`); an entry's storage key is `<kind>:<project ID>`, its object ID the project's, its plaintext names the kind and the reader checks it (`crypto/drafts.ts`). The last-byte masks are gone. Drafts of the earlier layout are moved on first use to the kind their format shows and the project their mask gives, so autosaved work survives; a draft another identity sealed stays where it was. Architecture §17 and the entries that named the masks. Tests: `apps/web/src/crypto/setup.test.ts` › "keeps kinds apart whatever project IDs the server chooses (R1-L11)" (the reviewer's probe: Basics of Y and the kept upload of X), "reads only a draft of the kind asked for, whatever the storage key holds", "moves the drafts of the earlier layout to their kind, by what they hold (R1-L11)".

### R1-L12 — A presigned GET outlives revocation and bypasses a link's code

- **Location:** `apps/api/src/ygg_api/exports/links.py:446-449`; `apps/api/src/ygg_api/settings.py:247-252` (24 hours by default).
- **Impact:** a URL already issued keeps working after revocation until the purge, and a protected link's URL (in the browser's history and downloads) downloads without the code for up to a day.
- **Fix:** document both; consider a short TTL for protected links.
- **Scope:** code, docs.
- **Resolution:** **Fixed in batch 5** (PR #112). `YGG_EXPORT_DOWNLOAD_URL_TTL_SECONDS` now defaults to 300 seconds and accepts 60 to 3600 (was 86,400, up to a week), for every link: an issued URL works without the code and after a revocation for minutes, not a day. A download in progress is not cut off (the storage host checks the signature when the request starts), and resuming later goes through the link, which presigns again (`curl -C -`). The remaining window is documented: threat model §4 and limit 14, architecture §18, `exports/links.py`, `settings.py` and `deploy/.env.example`. An instance that set the variable above an hour must lower it (the setting refuses it at start). Tests: `apps/api/tests/test_export_links.py::test_link_downloads_signed_out` (the default).

### R1-I1 — `worker`-destination archives are written with the default umask

- **Location:** `sdk/python-processor/src/yggdrasil_processor/export/sinks.py:180-181`.
- **Fix:** create the folder 0700 and the parts 0600.
- **Resolution:** **Fixed in batch 5** (PR #112). `DirectorySink` (`sdk/python-processor/src/yggdrasil_processor/export/sinks.py`) creates the export's folder 0700 (and sets it so if it existed) and each part 0600 with `os.open`, whatever the umask; the output folder itself is the operator's. Threat model limit 16. Tests: `sdk/python-processor/tests/test_export.py::test_worker_destination_and_purge` (under umask 022, the folder is 0700 and the part 0600).

### R1-I2 — The trust store's project and seen-keys entries share an ID space

- **Location:** `apps/web/src/crypto/trust.ts:158-193`. A project whose ID equals the user's ID collides with the seen-keys entry; it fails closed (denial of service only).
- **Resolution:** **Spec text in batch 1** (PR #108): YGG1 1.3 §10.1 ("Kinds of entries": kept apart where they are stored; readers check the kind). **Fixed in the web app in batch 3** (PR #110): project entries are stored under `project:<project ID>` and the seen keys under `seen-keys` (`crypto/trust.ts`); a reader checks the shape of what it opened (a project's trust, or seen keys), and an entry of the other kind is `unreadable`, never reinterpreted. Entries of the earlier layout move on first use (the one under the user's own ID is opened to tell seen keys from a project). Tests: `apps/web/src/crypto/projects.test.ts` › "keeps a project whose ID is the user's apart from the seen keys (R1-I2)", "moves the entries of the earlier layout to their kind (R1-I2)".

### R1-I3 — Page script can add a persistent unlock slot from any unlocked session

- **Location:** `apps/web/src/crypto/service.ts:1161-1275`. Limit 8 and question 9 say "on a trusted device"; any unlocked session suffices.
- **Resolution:** **Documented in batch 6** (PR #112): threat-model limit 8 and question 9 say that script in any session whose keys are unlocked can add an unlock slot of its own (a passkey slot over a PRF output it chose, or a new recovery code while keeping the old slot), signed by the identity, which outlives lock and sign-out; the defences stay the CSP and SRI. Requiring a fresh, server-verified WebAuthn assertion for slot additions is not implemented.

### R1-I4 — The revision floor accepts the same revision again

- **Location:** `packages/crypto/src/bound.ts:329-331`; `crypto.py:798-799`. Two concurrent writes of revision n+1 can both exist; the server can serve the loser.
- **Resolution:** **Documented in batch 6** (PR #112): threat-model limit 19 ("One revision, two contents"). Both objects are authentic members' writes; binding the previous revision's ciphertext into the context is left to a later format version.

### R1-I5 — Project texts and review reasons are bound only to the project and type

- **Location:** `apps/web/src/projects/data.ts:224-238`; `apps/web/src/annotate/api.ts:221-229`. They can be swapped or rolled back within a type.
- **Resolution:** **Documented in batch 6** (PR #112): threat-model limit 19 ("Project texts and review reasons are bound to their project and type only"): the protocol shown as the notes or the reverse, an earlier text served, a reason attached to another annotation. Binding texts to their field and reasons to the annotation, revision and verdict is left to a later format version.

### R1-I6 — Asset role and member authorship are server columns

- **Location:** `apps/web/src/data/assets.ts:437`; `apps/web/src/annotate/TaskPanel.tsx:385-403`.
- **Resolution:** **Documented in batch 6** (PR #112): threat-model limit 19 ("An asset's role and an annotation's author are server columns"): a member's mask or a deleted image shown among a series' images, and another member's annotation attributed to the reader (loaded into the reader's slot) or to someone else. Putting the role into the asset's metadata is left to a later format version.

### R1-I7 — Spec nits

Version 1 AADs are 26 to 57 bytes, not 25 to 57; unbound HPKE `info` is 58 to 89 bytes; the version 2 AAD range contains the chunk AAD's 61 bytes (for a 3-byte type, which none is); offsets for `L` near 2⁵³ are not exact in TypeScript; neither decoder enforces the `email` form.

- **Resolution:** **Fixed in batch 1** (PR #108): YGG1 1.3 §3.3, §4, §6.1, §8 and §13.1 correct the counts and add the notes (no context-bound type may have a 3-byte name; a reader MAY refuse a container longer than 2⁵³ − 1 bytes; decoders check an email's length and UTF-8, not its form).

## Fix batches (one PR each)

1. **YGG1 1.3 and its adoption**, in two PRs. PR #108: the format of every finding that needs one (R1-H1, R1-M2, R1-M3, R1-L2), the spec text of R1-M1, R1-L3, R1-L11, R1-I2 and R1-I7, both libraries and their vectors; R1-H1 adopted end to end (web, API, export worker, scripts, the shipped descriptor); R1-M2 in the web app (refusal before signing, key changes per record, old states replayed again); R1-L2 in the readers; this record. PR #109: R1-M3 adopted end to end (job statements in the web app, the processor API and the runner; output signatures version 2 written by processors and export workers and verified by readers; §2.3 for every member kind in the runner, and other processors' outputs checked by their signatures); the R1-L2 mark.
2. (merged into batch 1)
3. Web trust and keys (PR #110): R1-M1 (reset), R1-L3 (offer a rotation), R1-L5, R1-L11, R1-I2.
4. Web grant scope: R1-M4, R1-L7, R1-L8, R1-L9, R1-L1.
5. API and export operations, with batch 6 (PR #112): R1-L4, R1-L10, R1-L12, R1-I1; the export workers list's deployment badge follows the signed descriptor as the export confirmation does (R1-L1).
6. Docs, with batch 5 (PR #112): threat model §4 and limits 3, 8, 14, 15, 16, 17, 19, 20, 22, 23, question 9; R1-L6, R1-I3 to R1-I6. Limits 15 and 20 were rewritten by batches 1 and 4 and are unchanged here.

## Tracking and resolution

| Finding | Batch | Resolution |
| --- | --- | --- |
| R1-H1 | 1 | Fixed (YGG1 1.3 §4.3, §6.3; adopted in the web app, the API, the export worker and `scripts/export.ts`; PR #108) |
| R1-M1 | 1 (spec), 3 | Fixed (YGG1 1.3 §14.2, §15.1, PR #108; the web app's reset, dialog and docs, PR #110) |
| R1-M2 | 1 | Fixed (YGG1 1.3 §14.1, both replayers, the web app; PR #108) |
| R1-M3 | 1 | Fixed (YGG1 1.3 §2.3, §6.2, §6.3, PR #108; adopted in the web app, the API, the runner and the export worker, PR #109); qualified by R2-M1, fixed in PR #113 |
| R1-M4 | 4 | Fixed (signed descriptor decides level, modality, trigger targets and parameters; PR #111) |
| R1-L1 | 4 | Fixed (bundled-ness pinned from the signed descriptor hash; PR #111) |
| R1-L2 | 1 | Fixed (format and readers PR #108; the UI mark PR #109); qualified by R2-L1 (outputs of the removal epoch keep verifying), documented in PR #113 |
| R1-L3 | 1, 3 | Documented (YGG1 1.3 §14.3, PR #108); the rotation offered after a confirmed key change (PR #110) |
| R1-L4 | 5 | Fixed (a slot's credential ID cannot be registered again; PR #112) |
| R1-L5 | 3 | Fixed (seen keys by signed email, from the replayed history; PR #110); qualified by R2-L2 (founders known by account only), documented in PR #113 |
| R1-L6 | 6 | Documented (limits 8, 22, 23, architecture §16; PR #112) |
| R1-L7 | 4 | Fixed (the crypto worker grants only verified outputs; PR #111) |
| R1-L8 | 4 | Fixed for `type`; status, modality, role and state documented in limit 19 (PR #111) |
| R1-L9 | 4 | Fixed per session (worker floor), YGG1 §4.1 and limit 19 text (PR #111) |
| R1-L10 | 5 | Fixed (the sweep matches project and export ID; PR #112) |
| R1-L11 | 1 (spec), 3 | Fixed (YGG1 1.3 §10.2, PR #108; drafts by kind, migrated, PR #110) |
| R1-L12 | 5 | Fixed (download URLs live 5 minutes by default, an hour at most; the window documented in limit 14; PR #112) |
| R1-I1 | 5 | Fixed (worker archives 0700/0600; PR #112) |
| R1-I2 | 1 (spec), 3 | Fixed (YGG1 1.3 §10.1, PR #108; trust-store kinds, migrated, PR #110) |
| R1-I3 | 6 | Documented (limit 8, question 9; PR #112) |
| R1-I4 | 6 | Documented (limit 19; PR #112) |
| R1-I5 | 6 | Documented (limit 19; PR #112) |
| R1-I6 | 6 | Documented (limit 19; PR #112) |
| R1-I7 | 1 | Fixed (YGG1 1.3 text, PR #108) |
