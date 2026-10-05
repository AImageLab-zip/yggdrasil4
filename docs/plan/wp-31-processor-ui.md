# WP-31 · Processor UI and triggers

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-16, WP-22, WP-26, WP-29b, WP-30
- **Spec:** §8 (processors get the least access that works), §10 (authorization, triggers), §11 (step 6); `docs/architecture.md` §4.6, §12

## Goal

Project admins register and run processors from the web app. Proposals flow into the normal review workflow.

## Inputs from earlier WPs

- WP-29/29b: registration (`processor` record signed by the admin's client, registration ID generated client-side), tokens, job creation with key grants and a `GrantedPayload` for parameters, job and log listings.
- WP-14b: signing records and rotating epochs in the worker. WP-16: the wizard frame with the processors step placeholder; manifest processor entries (`trigger`, `access`, output bindings).
- WP-21/22: the upload orchestrator, where the on-upload trigger hooks in. WP-26/28: the task panel and labelmap review.
- WP-30: the threshold processor for end-to-end tests.

## Scope

- **Registration** (wizard step 6 and project settings):
  - paste or upload the descriptor and public keys; add or update the manifest entry;
  - the admin signs the registration in the worker.
- **Tokens:** show once, rotate, revoke.
- **Access:**
  - per-job by default;
  - full-project access shows a badge to every member, and revoking it rotates the epoch.
- **Parameters:** a form rendered from the descriptor's JSON Schema.
- **Manual run:** on a selection, the client re-seals the input object keys to the processor's public key (`object-key-grant`), encrypts the parameters, and creates the job.
- **On-upload trigger:** the upload orchestrator creates the jobs for new series.
- **Jobs list:** status, progress and logs, decrypted client-side.
- **Proposals** appear in the task panel and on viewers, with accept, edit and reject.

## Out of scope

The shared processor catalog (Phase 3).

## Acceptance

- E2E with the threshold processor: register → manual run → proposal accepted.
- The on-upload trigger fires for a new series.
- `make check` is green.

## Handoff notes

**What exists**

- **Worker** (`apps/web/src/crypto/processors.ts`, `service.ts`): `signLogRecord` takes `processor` records; `wrapForProcessor`, `removeProcessor` (rotation for full-project access), `grantKeys` (per-job only), `sealJobParameters`, `openJobLogs`; error code `no-processor`. Processor keys always come from the verified log. Tests in `crypto/processors.test.ts`.
- **`apps/web/src/processors/`:**
  - `descriptor.ts`: `parseDescriptor` (exact bytes, SHA-256, schema check), `parsePublicKeys`, `entryIdOf`, `newEntry`, `bindable`, `entryProblems` (the server's `_check_entry`).
  - `parameters.ts` + `ParametersForm.tsx`: the form from the descriptor's JSON Schema (`parameterForm`, `initialValues`, `parameterProblems`), JSON text for other schemas.
  - `inputs.ts`: `jobInputs` (client mirror of `inputs.collect`; rows must name the parent they were listed under), `MissingAnnotation`.
  - `api.ts`: `processorsQuery`, `jobsQuery` / `jobQuery` (polled while open), `jobLogQuery` (decrypted lines, progress, failure), `register`, `shareKey`, `rotateToken`, `revoke`, `removeProcessor`, `runJob`, `cancelJob`.
  - `trigger.ts`: `onUploadProcessors`, `uploadTargets`, `startUploadJobs`.
  - UI: `ProcessorsPanel.tsx` (entries, registrations, New token / Revoke / Remove / Share the project key), `RegisterDialog.tsx` (+ `TokenNotice`), `JobsPanel.tsx`, `RunDialog.tsx` (`RunProcessorButton`, `manualProcessors`, `targetOf`), `ProcessorBadges.tsx` (`AccessBadge`, `FullAccessBadges`).
- **Pages:** `pages/Processors.tsx` at `/projects/$projectId/processors` (linked from the project page as "Processors"); the setup wizard's step 6 is `wizard/ProcessorsStep.tsx` (no longer a placeholder; `DraftProcessor` in `model.ts`, task renames and removals follow output bindings); the workspace top bar has "Run a processor" and the full-access badges; `ProjectBadges` shows the badges everywhere.
- **Task panel:** `annotate/Proposals.tsx` lists processor proposals per task in annotate mode (Accept/Reject for reviewers; "Use this answer" for form types, saved with `derivedFrom`); labelmap fields get the verdicts too. `VerdictDialog`, `PendingVerdict` and `processorLabel` are exported from `ReviewSection.tsx`. `projects/manifest.ts` has `usePublishedManifest` (moved from the workspace).
- **Upload:** `upload/run.ts` records each sealed asset's metadata, PATCHes a DICOM series' `enc_meta` with its canonical `geometry` once all its instances are uploaded (`dicomVolume`, newly exported as `@yggdrasil/cornerstone/geometry`), and calls `RunDeps.onUploaded` with the series it finished; the upload page starts the on-upload jobs and reports them (`upload-jobs`).
- **Guide anchors:** `processors-panel`, `processor-register`, `processor-entry`, `processor-entry-register`, `processor-row`, `processor-name`, `processor-access`, `processor-status`, `processor-new-token`, `processor-revoke`, `processor-remove`, `processor-{token,revoke,remove}-dialog`, `processor-{token,revoke,remove}-confirm`, `processor-share-key`, `register-dialog`, `register-descriptor-file`, `register-descriptor`, `register-described`, `register-keys`, `register-entry`, `register-problems`, `register-submit`, `register-no-entry`, `processor-token`, `processor-token-id`, `processor-token-value`, `processor-token-done`, `jobs-panel`, `job-row`, `job-toggle`, `job-status` (`data-status`), `job-details`, `job-progress`, `job-log`, `job-log-line`, `job-error`, `job-cancel`, `run-processor-open`, `run-dialog`, `run-processor`, `run-target`, `run-submit`, `run-error`, `parameters-form`, `parameter-<key>`, `parameters-json`, `proposals`, `proposal` (`data-status`), `proposal-author`, `proposal-status`, `proposal-adopt`, `proposal-accept`, `proposal-reject`, `project-processors`, `project-full-access`, `upload-jobs`, `wizard-processors`, `wizard-processor`, `wizard-processor-trigger`, `wizard-processor-output`, `wizard-processor-add`, `wizard-processor-notice`.
- **Docs:** architecture §3 (series geometry), §4.7 (processor keys), §12 (*Processor UI and triggers*).

**Verification**

- `make check` green: pytest 767 passed, 1 skipped; Vitest web 151 (new: `crypto/processors.test.ts` 5, `processors/processors.test.ts` 6, a proposals test in `AnnotateSection.test.tsx`), every other suite unchanged. `make gen`: no drift.
- `e2e/processors.spec.ts` (`CI=1 playwright test e2e/processors.spec.ts --retries 0`: 4/4 in the last two runs, the second after the final code change):
  - register the threshold processor from `examples/threshold/descriptor.json` and `ygg-processor keygen` / `public-keys` keys; the token and registration ID are shown once;
  - upload the orientation phantom through the real ingest: the on-upload trigger creates one series job with the series and its 32 instances granted (33 inputs, all granted); cancel it from the jobs list;
  - manual run from the workspace with `threshold` = 340 from the parameter form; `uv run ygg-processor run threshold:process --once` against the suite's API claims that job and succeeds; the jobs list decrypts "info: series 1 of 1: N voxels above 340" with 100 % progress;
  - the proposal appears in the task panel and is accepted there; from Node it is `accepted`, task `bone@1`, and its mask has labelled voxels;
  - full-project access: registration shares the epoch key (`holdsKey`), the badge shows, removal revokes it, the badge goes and the project is at epoch 2;
  - the wizard's Processors step adds the `threshold` entry and a `threshold-mask` labelmap task from the descriptor; the review JSON holds both.
  - axe runs on the register dialog, the run dialog, the jobs list, the remove dialog and the wizard step.
- Whole suite: `CI=1 pnpm exec playwright test --retries 0`: 44 passed (before the last change, which only narrows `inputs.ts` to rows that name their parent).

**Decisions and deviations**

- **Entries in the wizard, registrations after publishing.** The server registers only processors the current manifest enables, so the wizard step edits entries (from a descriptor) and registration happens once the manifest is published, below the entries or on the Processors page. The register dialog does not add a missing entry itself; it links to the step.
- **Series geometry is written by the uploading client** (architecture §3). Without it the SDK cannot load a browser-uploaded DICOM series (`has no volume geometry`), so the on-upload trigger would have been useless; this fills WP-22's open follow-up for DICOM.
- **On-upload jobs need `jobs.run`**, as the server already requires for creating jobs. Uploaders without it (annotators with only "can upload") start nothing; the upload page says an admin must run the processor.
- **Manual runs are open to any processor whose descriptor supports `manual`**, including entries whose trigger is `on-upload` (re-runs after a failed or cancelled job).
- **One job per target** for on-upload runs (per series, study or patient), with the descriptor's default parameters.
- `ygg-admin dev-processor-result` stays for `e2e/labelmap.spec.ts`, which needs a proposal of a given shape (WP-30's note).

**Follow-ups**

- **Decided (WP-34 session, by the user):** uploaders without `jobs.run` do not create on-upload jobs. The server keeps requiring `jobs.run` to create a job, and the upload page tells such an uploader to ask an admin to run the processor (architecture §12). No change to the code.
- **NIfTI and NRRD series get no `geometry`** in their metadata yet, so processors cannot load them (`load_series`); compute it at upload from the file header (`readVolumeFile` reads the whole file) or let the SDK fall back to the file's own affine.
- **Geometry proposals** (shapes written by processors) are listed in review mode only; annotate mode lists proposals of form types and labelmaps.
- The jobs list shows the newest 100 jobs without paging or filters; job targets show their kind, not the pseudonym or series.
- The descriptor chosen in the wizard step is not remembered for the registration (the admin chooses the file again).
- Proposals name the processor as "Processor {entry} {version}" (the provenance), not the descriptor's name.

**Gotchas**

- A page load locks the keys: E2E tests that `page.goto` a project route must unlock again on that page (`visit` in `processors.spec.ts`); `unlockWithRecoveryCode` waits for the Projects heading, so it only fits `/`.
- React Aria radios in `RadioGroup` are covered by their indicator: click the label text, not the input.
- `ygg-processor run` needs its `--work-dir` to exist, and logs to stderr (the spec attaches it as `processor.log`).
