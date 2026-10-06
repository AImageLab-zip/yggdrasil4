# WP-49 · Processor trust II: signed outputs and verified grant scope

- **Status:** todo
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
