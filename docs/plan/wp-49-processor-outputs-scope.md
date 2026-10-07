# WP-49 · Processor trust II: signed outputs and verified grant scope

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-B)
- **Depends on:** WP-48
- **Spec:** §6 (proposals), §10 (per-job access); `specs/ygg1/README.md` v1.1 (§6.2); `specs/processor/api-v1.md`; `docs/architecture.md` §4.6, §12
- **Findings:** M2 (processor-written data) and M3 of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

Members accept only outputs their processor really wrote, and a per-job grant covers only what is really inside the job's target, whatever the server says.

## Inputs from earlier WPs

- **M2, processor half.** Processor-written objects use random keys sealed to `pk_e`, which anyone can do, so the operator can inject "processor proposals", masks and job log lines that authenticate (`apps/web/src/crypto/service.ts:465-477`, `data.ts`). Since WP-47 the worker refuses `sealed` for member kinds; processor kinds still accept any sealed key.
- **M3 (medium, read only).** `apps/web/src/processors/inputs.ts:84-197` (`jobInputs`) picks a job's inputs by filtering on the server-returned `patientId`, `studyId` and `seriesId`, and `service.ts:1252` (`grantKeys`) derives and grants a key for any ID it is given. An operator who runs or colludes with a per-job processor lists arbitrary object IDs as children of the target, across sites too (site scoping is server-only), and the triggering member's worker grants them: per-job access is then effectively full-project.
- **WP-46:** output signatures (§6.2) in both libraries. **WP-47:** entity metadata bound to its parent, so the worker can check a hierarchy itself. **WP-48:** the processor's anchor and bound grants.

## Scope

- **SDK signs** every object it writes: derived assets, result payloads, job log lines and failure details (`runner.py`, `outputs`).
- **API** stores the signatures with the objects (migration; contract fields from WP-46) and returns them; it refuses processor writes without one.
- **Web verifies** each processor-written object against the processor's Ed25519 key from the verified log before showing or accepting it (proposals, masks, logs, failure details). An unsigned or wrongly signed object is shown as unverifiable and cannot be accepted.
- **Grant scope:** before granting, the worker opens each candidate's `enc_meta` and checks that its bound parent chain reaches the job's target; candidates that fail are left out and reported. The run dialog (`processors/RunDialog.tsx`) shows what the job will receive (counts of patients, studies, series and assets) before the member confirms.
- **Docs:** arch §4.6 and §12; the processor guide.

## Out of scope

Threat-model text and the G2 package (WP-50). Processor UI follow-ups (WP-65).

## Acceptance

Write each regression test first, run it on the unfixed code and record the failure in the handoff notes.

- Web test: a "proposal" whose payload key is sealed to `pk_e` by someone other than the processor (the server) is refused (before: shown as a valid proposal); so is a log line or mask without a valid signature.
- Web test: when the listing names a series of another patient (or another site) as a child of the job's target, `jobInputs` leaves it out and `grantKeys` is never called for it (before: granted).
- SDK tests: every output carries a signature that verifies against its registration keys; the interop test verifies Python signatures in TypeScript.
- API tests: processor writes without a signature are 422.
- E2E: `processors.spec.ts` and the golden path accept a signed proposal; the run dialog shows the scope.
- `make check` and `make e2e` are green; `make gen` has no drift.

## Handoff notes

*Written by the session that executes this WP.*

**What exists**

- **SDK** (`sdk/python-processor/src/yggdrasil_processor/runner.py`): `Context` carries the processor ID and its Ed25519 seed; `Context.seal(object_id, plaintext, BoundContext, revision)` writes a version 2 small object under a fresh key sealed to `pk_e` and returns a `SealedPayload` with `signature`; `Context.sign(type, object_id, sealed_key, content, revision)` signs under the verified root (`sign_output`). Log lines and failure details are bound to `BoundContext.job_log(project, job)`, result payloads to `annotation_payload(project, target, task)`, assets are signed over their sealed key and 37-byte header (`_Sealed.signature`, sent as `signature` in the upload request). `open_payload` opens version 2 only (processors' input payloads too).
- **API**: migration `0018` adds `signature` (LargeBinary, nullable; plaintext, spec §4 updated) to `assets`, `annotation_revisions` and `job_logs`; failure details keep theirs inside `jobs.error`. `ygg_api.schema.OutputSignature` (64 bytes). Processor writes require it: `SignedPayload` (logs), `SignedJobError` (fail), `UploadAsset.signature`, `ResultPayload.signature` (422 `validation` without it); idempotent retries compare it. Members read it back: `SealedPayload.signature` (job logs and `error`), `Payload.signature` on annotation revisions (refused on a `derived` payload), `AssetOut.signature` (null for members' assets). `ygg-admin dev-processor-result` passes a payload's `signature` through.
- **Web worker** (`apps/web/src/crypto/`): `outputVerifier(root, processors)` / `VerifyOutput` (`data.ts`) check a processor output against the verified log (unsigned or unverified → `authentication-failed`, no candidate processor → `rejected`; removed processors still verify). `openPayloads` takes it: processors' payloads must be signed by a registered processor of the manifest entry the provenance names (`EncryptedPayload.processor`) and be version 2 (the version 1 branch is gone). `openJobLogs(projectId, { id, processor }, items)` verifies each line against the job's processor and opens version 2 bound to the job. `decryptChunks` verifies a `sealed` asset (`ObjectKeyRef.signature`, `verifyAsset`) before decrypting, once per asset ID, sealed key, signature and header (`ProjectKeys.verifiedAssets`). `crypto/testing.ts` has `TestProcessor` (register in a `ProjectLog`, `sign`, `seal`).
- **Web pages**: `annotate/api.ts` `encryptedPayload(row)` (also used by `wizard/orphans.ts`); `data/assets.ts` passes the asset row's `signature`; `processors/api.ts` passes job and signature to `openJobLogs`. The task panel's proposals, review mode and the labelmap field show an output that does not decrypt or verify as such (`proposal-unverifiable`, `review-unverifiable`, `labelmap-proposal-unverifiable`) and disable Accept (and Show for labelmaps).
- **Grant scope (M3)**: `processors/inputs.ts` `jobInputs(projectId, descriptor, targets, worker = keyWorker())` returns a `JobScope` (`inputs`, `counts` by kind, `leftOut` with reasons). Every listed study, series and source asset is opened with `openRows` against the parent it was listed under (not its column); a required annotation is opened (`openAnnotations`, so its target binding and, for a processor's, its signature are checked) and its target's chain walked up through `GET` and `openRows` until it reaches a verified object of the target; a referenced derived asset is granted only when the verified payload names its ID. `processors/api.ts` `jobScope(queryClient, projectId, processor, targets)` (verified descriptor first) and `runJob(…, scope?)`, which grants exactly `scope.inputs`. `RunDialog.tsx` computes the scope when it opens and shows "The job receives … patients, … studies, … series, … assets and … annotations." (`run-scope`), a left-out warning (`run-scope-left-out`) and scope errors (`run-scope-error`, e.g. a missing required annotation); Run waits for the scope.
- **E2E and scripts**: `FreshProject.registerProcessor(entry, descriptor)` registers a processor with fresh keys; `propose` writes a version 2 payload signed as it (the labelmap spec's manifest gained a `threshold` entry). `annotations()` opens version 2 only. `scripts/processor.ts status` verifies signatures (`verifyOutput` against the job's processor) and opens version 2.
- **Docs**: arch §4.4 (processors' outputs), §4.6 (verified grant scope), §4.7, §4.8, §12; spec §4; `specs/processor/api-v1.md` and the `specs/README.md` Unreleased entry (server refuses unsigned writes; no schema change); SDK README; docs site `processor-sdk.mdx`.

**Regression tests first (run on the unfixed code)**

- `sdk/python-processor/tests/test_runner.py::test_every_output_is_signed`, and `FakeApi` now reading outputs as a member (signature, version 2, bound to job or target and task): on the old runner 9 tests failed (`the annotation-payload … is not signed`).
- `apps/api/tests/test_processor_outputs.py::test_processor_writes_must_be_signed`: on the old API the unsigned log line was accepted (204) and a signed one refused (422, `signature` was an unknown field).
- `apps/web/src/crypto/data.test.ts` "refuses a processor's payload the processor did not sign (M2)": on the old worker the server-sealed unsigned payload, one signed by an unregistered key, one with another output's signature and one relabelled to another entry all opened (4 of 5 "opened"). "decrypts a processor's asset only with its signature…": the old worker decrypted the unsigned asset. `crypto/processors.test.ts` job-log cases: the old `openJobLogs` opened unsigned version 1 lines (the API changed shape too, so the cases fail outright on the old code).
- `apps/web/src/processors/inputs.test.ts` (M3): with the old `inputs.ts` the scope granted 9 objects instead of 5: the other patient's study, series, image and annotation, listed under the target with rewritten parent columns. Now they are left out (`authentication-failed`, `outside-target`) and never reach `grantKeys` (`runJob` grants `scope.inputs` only).
- `apps/web/src/annotate/AnnotateSection.test.tsx` "shows a proposal that does not verify as such…": Accept and "Use this answer" disabled.

**Verification** (this session)

- `make check`: green (pytest 1064 passed, 6 skipped; web 332; the other suites).
- `uv run pytest sdk/python-processor/tests`: 399 passed, 1 skipped; on Python 3.10 (`uv run --isolated --no-project --python 3.10 …`): 399 passed, 1 skipped.
- `YGG_REQUIRE_INTEROP=1 uv run pytest sdk/python-processor/tests/test_crypto_interop.py`: 1 passed (Python output signatures verified in TypeScript and back, as since WP-46).
- `make e2e` on a fresh `ygg_e2e`: 67 passed, 2 skipped (opt-in). Among them `processors.spec.ts` (the run dialog shows "The job receives 0 patients, 0 studies, 1 series, N assets and 0 annotations." with nothing left out; the SDK's signed log decrypts in the jobs list; its signed proposal is accepted), the golden path (scope shown, signed proposal accepted) and `labelmap.spec.ts` (a proposal signed by a registered processor is shown, started from, rejected and accepted).
- `make gen`: no drift.

**Deviations**

- The server checks only a signature's presence and length, not that it verifies: clients verify against the signed log, and a server check would add nothing against the server itself.
- A referenced derived asset enters a job's scope when the verified payload names its ID (a type-agnostic search of the payload), not by its plaintext `assets` column or its series column; processors' derived assets have no `enc_meta` to bind them.
- Annotations whose target is a processor's derived asset (no `enc_meta`) cannot have their chain verified and are left out of a scope.
- `runJob` now always works out the scope (also for full-project processors, which receive no grants), which keeps the WP-48 rule that an unverified descriptor cannot run.

**Follow-ups**

- WP-50: make `openSmallObject` / `open_small_object` refuse version 1 for the context-bound types (WP-46 follow-up). The apps no longer open version 1 for them, but the 1.0 vectors (`small-objects.json`) use `entity-meta` and `annotation-payload`, so this needs a vector decision.
- The SDK does not verify output signatures of processor-written inputs (other processors' accepted proposals and their masks): the lease carries no signature. Per-job grants come from a member who verified them; a full-project processor opens sealed keys itself. An additive `signature` on lease objects would close it.
- Run dialog: the counts sentence lists zero kinds ("0 patients") for series jobs; wording polish with WP-65.
- Existing dev data: processor outputs written before WP-49 (unsigned, version 1) now show as unverifiable and cannot be accepted; run the processors again. The play worktree (`ygg_play`) was not touched.

**Gotchas**

- `openJobLogs` takes the job (`{ id, processor }`, the registration ID from `JobDetail.processor`), not just the items.
- An `EncryptedPayload` of a processor should carry `processor` (the provenance's manifest entry); without it any registered processor's signature is accepted.
- `jobInputs` needs the project's keys in the worker (`jobScope` ensures `projectKeysQuery`); its `worker` parameter lets tests pass a test worker.
- E2E `FreshProject.propose` needs `registerProcessor` first, and the manifest must have that processor entry with output bindings for the proposal's tasks.
