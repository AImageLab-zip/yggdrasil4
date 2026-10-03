# WP-30 · Processor SDK and reference processors

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-03, WP-29
- **Spec:** §10 (SDK, examples), §18 (one reference processor); `docs/architecture.md` §12, §15 (deviation 5)

## Goal

Processor authors write one function. The `yggdrasil-processor` SDK handles claiming, decryption, upload and result posting.

## Scope

- **SDK** (`sdk/python-processor`, Python ≥3.10):
  - configuration: API URL, token, keys file;
  - a claim loop with backoff;
  - verification of epoch records and admin signatures against the admin keys pinned at registration;
  - YGG1 decryption of inputs; running the user's function; encrypting outputs to the project key (sealed object keys); upload;
  - posting results, heartbeats and logs;
  - graceful shutdown.
- **CLI:** `ygg-processor keygen` and `ygg-processor run module:function`.
- **Docker template** for processors.
- **Examples:**
  - a **threshold segmentation** processor (CPU), used by the CI end-to-end test;
  - the **TotalSegmentator** reference processor: a Dockerfile with weights download and a documented manual test with `--fast` on CPU (GPU optional).
- **CI:** an SDK test matrix on Python 3.10 to 3.14.

## Out of scope

Processor UI (WP-31) and interactive processors (Phase 3).

## Acceptance

- CI end-to-end: seed project + registered threshold processor → job → a proposal labelmap appears through the API.
- The SDK unit tests pass on every Python version in the matrix.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
