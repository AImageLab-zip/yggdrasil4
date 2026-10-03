# WP-30 · Processor SDK and reference processors

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-03, WP-19, WP-29b
- **Spec:** §10 (SDK, examples), §18 (one reference processor); `docs/architecture.md` §12, §15 (deviation 5)

## Goal

Processor authors write one function. The `yggdrasil-processor` SDK handles claiming, decryption, upload and result posting.

## Inputs from earlier WPs

- `yggdrasil_processor.crypto` (WP-02, WP-03): assets and small objects, HPKE, `replay_log`, `verify_epoch_record`, `open_epoch_chain`. `decrypt_asset` holds a whole asset in memory; add a streaming decrypt-to-file for large inputs (WP-02 follow-up).
- Trust (WP-03 follow-up): replay `GET …/log` from seq 1 with TOFU on the root, check the processor's own `processor` record, and call `verify_epoch_record` on the context's epoch record before sealing to `pk_e`; full-project access opens `context.wrap` with `open_epoch_chain(project, x25519_private, EpochWrap(...), state.epochs)`.
- Inputs are described by `entity-meta-v1` (WP-19): the asset's format tells the function how to read it.
- CI: the `sdk` workflow already runs the SDK tests on Python 3.10–3.14 plus the TS interop job (WP-02).

## Scope

- **SDK** (`sdk/python-processor`, Python ≥3.10):
  - configuration: API URL, token, keys file;
  - a claim loop with backoff;
  - verification of the log and epoch records against the admin keys pinned at registration;
  - decryption of inputs (granted or full-project keys) and parameters; running the user's function; encrypting outputs to the project key (sealed object keys); upload;
  - posting results, heartbeats and logs;
  - graceful shutdown.
- **CLI:** `ygg-processor keygen` and `ygg-processor run module:function`.
- **Docker template** for processors.
- **Examples:**
  - a **threshold segmentation** processor (CPU), used by the CI end-to-end test;
  - the **TotalSegmentator** reference processor: a Dockerfile with weights download and a documented manual test with `--fast` on CPU (GPU optional).

## Out of scope

Processor UI (WP-31) and interactive processors (Phase 3).

## Acceptance

- CI end-to-end: seed project + registered threshold processor → job (created by a test member client) → a proposal labelmap appears through the API and decrypts to a valid NIfTI aligned with the input.
- The SDK unit tests pass on every Python version in the matrix.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
