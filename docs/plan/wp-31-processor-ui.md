# WP-31 · Processor UI and triggers

- **Status:** todo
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

_To be written by the session that executes this WP._
