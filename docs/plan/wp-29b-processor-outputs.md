# WP-29b · Processor API II: logs, uploads and results

- **Status:** done-with-followups
- **Phase:** 1 — MVP *(may run alongside WP-19 to WP-24)*
- **Depends on:** WP-25, WP-29
- **Spec:** §6 (processor outputs start as proposals), §10 (job lifecycle steps 3–5); `specs/processor/api-v1.md`; `docs/architecture.md` §8, §12

## Goal

Processors write what they produce: encrypted logs, output assets and annotation results. (Split from WP-29 at G1.)

## Inputs from earlier WPs

- WP-29: tokens, leases and lease fencing, the job state machine.
- Contract (frozen at G1): log lines and error details are `job-log` small objects in `SealedPayload`s; each output asset names its annotation `target`; results reference only assets requested by the job for that target.
- Uploads (WP-11): `ygg_api.data.assets` (single PUT or multipart, completion with ListParts and HEAD, quota at slot and completion). Derived assets and the processor insertion path for annotations come from WP-25.

## Scope

- **Logs:** `POST …/jobs/{id}/logs` (idempotent by `seq`), member listing of a job's log lines (ciphertext; clients decrypt).
- **Uploads:** slots for derived assets under the target's series (`sealed` key mode), reusing the WP-11 code; `uploads:complete`; the first upload moves the job to `uploading`; `quota-exceeded`.
- **Results:** annotations with processor IDs, task refs from the lease outputs, provenance set by the server (processor ID and descriptor version, job ID, method, parameters hash), revision 1, status `proposal` or `accepted` with `autoAccept`; idempotent re-posts; `invalid-output`, `upload-incomplete`, `epoch-mismatch`.
- **Failure details** on `:fail`.
- **Audit:** results and uploads in the project audit log.

## Out of scope

The SDK (WP-30) and UI (WP-31).

## Acceptance

- Contract tests for every payload.
- A job runs end to end through the API with a test processor client (encrypting with `yggdrasil_processor.crypto`): claim → logs → upload → results → complete; the proposal is visible through the annotation API.
- Results are refused for assets of another job or target, for incomplete uploads and for a stale epoch.
- `make check` is green and the OpenAPI client is regenerated.

## Handoff notes

**What exists** (`apps/api/src/ygg_api/processors/`, migration `0009`)

- **`models.py`:** `job_outputs` (PK `(job_id, object_id)`; `kind` `asset | annotation`, the `target_kind`/`target_id` it was written for, the `lease_id` it was written under) and `job_logs` (PK `(job_id, seq)`; the line's object `id`, `time`, `epoch`, `sealed_key`, `ciphertext`). `OutputKind`.
- **`outputs.py`** (processor routes, tag `processor`, prefix `/v1/processors/{pid}/jobs/{jid}`):
  - `POST …/logs` (204): idempotent by `seq` (stored ones are skipped before the epoch check; duplicates in one request keep the first), `epoch-mismatch`, ≤1,000 lines per request, ≤100,000 per job (409 `log-full`).
  - `POST …/uploads`: `derived` + `sealed` assets with an empty `enc_meta`, filed under the series of the named target (one of the job's targets or inside one: `_inside`, `_output_target`; 422 `invalid-output` otherwise, also for patient/study targets); `duplicate-id`, `invalid-chunk-size` (only 65536), `invalid-size`, `epoch-mismatch`, `quota-exceeded`, `id-taken`, `already-uploaded`; asking again re-issues URLs; the first request moves `claimed`/`running` to `uploading`. Slots follow the contract (`put` or `multipart`, `expires`).
  - `POST …/uploads:complete` (204): only this job's assets (`unknown-asset`), `finish_upload` (ListParts, HEAD; `upload-incomplete`, `size-mismatch`), quota again, audit `asset.upload` (actor: the processor).
  - `POST …/results`: the task must be bound in the processor's entry of the current manifest, the target inside the job, referenced assets this job's for that target (`invalid-output`) and complete (409 `upload-incomplete`); then `_supersede` and `insert_processor_result` (job's site as scope); shared-check problems are rebased under `/body/annotations/{i}` and the target/task/type/asset ones become `invalid-output`. Re-posting an identical annotation returns the stored envelope; any difference, or an ID used by one of the job's assets, is 409 `id-taken`. Audit `annotation.create` (and `annotation.delete` for superseded ones).
- **`api.py`:** `writable()` (project row locked first, `active` required), `leased()` (was `_leased`), `epoch_mismatch()`, `envelope()`; lease asset objects omit `meta` when the asset has none (a processor-written asset).
- **`schema.py`:** `JobError` (moved here), `outputs_of(db, ids)`, `JobOut.load(db, row)`; `outputs` on every `job` payload and on member listings.
- **`job_routes.py`:** `GET /v1/projects/{id}/jobs/{jid}/logs?after=&limit=` (`JobLogPage`: contract-shaped lines as ciphertext, `next` = last `seq`); `JobDetail.error` (the sealed failure details).
- **Elsewhere:** `data/assets.py` exposes `over_quota`, `upload_for`, `finish_upload` and `AssetOut.encMeta` is `StoredAssetMeta` (`enc` may be empty); `RowOut.fields(row, meta=EncMeta)`; `insert_processor_result(..., site=)`. Spec §4 (Job row: outputs and log metadata), architecture §8 (processor path for derived assets) and §12 (*Outputs*).
- **Tests:** `apps/api/tests/test_processor_outputs.py` (7), every processor-API request and response validated against `specs/processor/api/`: the end-to-end run (claim → logs → upload → results → complete with SDK encryption; members decrypt the log lines, the proposal's payload and the mask asset with the epoch key; idempotent logs, uploads and results; `outputs`; audit), failure details in the job detail, a multipart output, upload checks (targets outside, patient target, unknown target, epoch, chunk size, size, duplicates, ID reuse, quota, unknown assets), result checks (another job's asset, an asset for another target, an incomplete upload, unbound task, wrong type, targets outside, a version lacking the task, changed re-post, stale epoch after a rotation for results, logs and uploads, lost lease), re-runs (supersede proposals and rejected results, an accepted one blocks, a new lease of the same job supersedes the lost one's), auto-accept.

**Verification:** `make check` green (pytest 680, of which 7 new; Vitest specs 300, crypto 181, plugin-api 29, ui 39, deid 91, web 139 and the other package suites). `make gen` regenerated `apps/api/openapi.json` and `apps/web/src/api/schema.d.ts`. Migration `0009` downgrades to `0008` and upgrades again; `alembic check` clean. `make e2e`: 41 passed.

**Deviations and decisions**

- **Processor assets have no `enc_meta`.** The frozen upload request carries none, so the row stores empty bytes; `AssetOut.encMeta.enc` is `""` for them and leases omit the optional `meta`. Clients read a derived asset through the annotation body that references it and need only the row's key fields.
- **Re-runs supersede unreviewed results** (WP-25's open question): `proposal` and `rejected` results of the same processor, task and target from another job or an earlier lease are tombstoned; an `accepted` one blocks a one-per-reader task (`annotation-exists`) until a reviewer rejects it.
- **The lease's `outputs` are checked by task ID** against the current manifest entry; the ref's version only has to define the task alike (the shared `check_task`), since the lease's manifest version is not stored.
- **Log retries skip the epoch check** for `seq`s already stored.
- **`ygg-admin dev-processor-result` stays.** Replacing it in `apps/web/e2e/fresh.ts` needs a TypeScript processor client (signed registration, grants, sealed uploads); WP-30's SDK and threshold processor are meant to drive the end-to-end test, so the swap moves there.

**Follow-ups**

- **WP-30 (SDK):** use `seq` from 0 per job and keep it across retries; seal log lines, error details, payloads (`revision` 1) and assets to `context.epoch.publicKey` with purpose `object-key` and the object's ID; send `chunkSize` 65536; complete uploads before posting results; on `epoch-mismatch` reload the context and re-seal; replace `dev-processor-result` in the E2E suite with the threshold processor.
- **WP-31 (UI):** read `GET …/jobs/{id}/logs` and `JobDetail.error` (open with the epoch key, purpose `object-key`, subject the line ID, small-object type `job-log`); show `outputs`; explain `annotation-exists` on re-runs (reject the accepted result first).
- **WP-32:** purges must delete `job_logs` and `job_outputs` with their jobs (cascade from `jobs`), and derived assets left by superseded results.

**Gotchas**

- Output routes lock the project row before the job (`writable()` then `leased()`); `:fail` still locks the job first (WP-29).
- `insert_processor_result` flushes, so later results in the same request can target (region level) or derive from earlier ones.
