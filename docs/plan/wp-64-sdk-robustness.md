# WP-64 · SDK robustness and packaging

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: processors)
- **Depends on:** WP-63
- **Spec:** §10; `specs/processor/api-v1.md`; `sdk/python-processor/README.md`; `docs/architecture.md` §12

## Goal

The processor SDK checks what it writes, survives interrupted downloads, uses its machine well, and is ready to publish on PyPI.

## Inputs from earlier WPs

- WP-30 follow-ups: the SDK does not validate annotation payloads against the type's body schema; it cannot resume interrupted downloads with Range requests and has no concurrency within one process; it is installed from the repository, not PyPI.
- WP-39: uploads send the bound size and checksum headers. WP-49: outputs are signed.
- The contracts in `specs/` are read by Python with `jsonschema` (`specs/README.md`, "Using the contracts").

## Scope

- **Validation:** before posting a result, validate each payload body against its type's body schema from the packaged `specs/` (ship the schemas the SDK needs inside the wheel), failing the job with a clear error.
- **Resume:** downloads resume with Range requests after a dropped connection, re-verifying each YGG1 chunk; a bounded number of retries.
- **Concurrency:** a setting for parallel downloads and uploads within one job, and an option to run several jobs at once in one process (bounded), with leases kept alive.
- **Packaging:** a release workflow for the SDK (trusted publishing to PyPI, triggered by an `sdk-v*` tag, sdist and wheel built reproducibly, the version from the tag); the README installs from PyPI. Publishing itself is the owner's action.

## Out of scope

Processor UI (WP-65). New reference processors.

## Acceptance

- SDK tests: an invalid payload fails the job before posting; a download cut mid-chunk resumes and produces the same plaintext; two jobs run concurrently in one process against the real API (`apps/api/tests/test_processor_sdk.py`).
- The packaging workflow builds the sdist and wheel in CI (dry run, no upload) and `pip install` of the wheel runs `ygg-processor --help`.
- The SDK suite passes on Python 3.10–3.14; `make check` is green; actionlint passes.

## Handoff notes

*Written by the session that executes this WP.*
