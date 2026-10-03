# WP-29b · Processor API II: logs, uploads and results

- **Status:** todo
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

_To be written by the session that executes this WP._
