# WP-29 · Processor API backend

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1; may run alongside WP-19 to WP-24)*
- **Depends on:** WP-10, WP-11, WP-25
- **Spec:** §2 (Processor role), §10 (processors), §13 (audit); `specs/processor/` (WP-01); `docs/architecture.md` §4.6, §12

## Goal

Implement the processor HTTP API frozen at G1. Processors are scoped, audited project members that pull work.

## Scope

- **Registration:**
  - an admin-signed descriptor plus the processor's public keys;
  - processor quota enforced.
- **Tokens:** scoped to one project and one processor, stored hashed, rotatable and instantly revocable.
- **Jobs:**
  - created by clients with input IDs, sealed key grants (one per input object key) and encrypted parameters;
  - states `queued | claimed | running | uploading | succeeded | failed | expired | cancelled`.
- **Claiming:** `jobs:claim` long-polls and returns a lease (`FOR UPDATE SKIP LOCKED`).
- **During a job:**
  - heartbeats, and encrypted progress and log lines;
  - output upload slots, reusing the WP-11 upload code.
- **Results:**
  - posted as annotations with provenance: processor ID and version, job ID, parameters hash;
  - status `proposal` unless the task auto-accepts.
- **Ending a job:** complete, fail and cancel. A Procrastinate periodic task requeues expired leases.
- **Epoch checks:** results and grants sealed to a non-current epoch are rejected.
- **Full-project access:** wired as wrap recipients (WP-10). Revoking it requires a rotation.
- **Audit:** every job and key grant is recorded in the project audit log.

## Out of scope

The SDK (WP-30) and UI (WP-31).

## Acceptance

- Contract tests against `specs/processor/` (request and response shapes).
- Lease expiry and requeue work.
- Token scope is enforced.
- Two processors claiming concurrently: exactly one wins.
- `make check` is green and the OpenAPI client is regenerated.

## Handoff notes

_To be written by the session that executes this WP._
