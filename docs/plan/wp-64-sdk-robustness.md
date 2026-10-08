# WP-64 · SDK robustness and packaging

- **Status:** done-with-followups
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

**What exists**

- **Payload validation** (`sdk/python-processor/src/yggdrasil_processor/payloads.py`): `validate_payload(type_ref, payload, what)` checks a payload against `urn:ygg:schema:annotation:payload:1` (body and selector) and its body against `urn:ygg:schema:types:<type>:body:<major>`, with `jsonschema` and a `referencing` registry (now a declared dependency); `PayloadError` (a `ValueError`) names the first problem's JSON pointer (`… is not a valid ygg.segmentation.labelmap@1 body: body/segments/0/value: 0 is less than the minimum of 1`). A type without a packaged schema is refused ("upgrade yggdrasil-processor"). `Job.add_annotation` validates at once; `Job.check_outputs()` validates every payload again, and the runner calls it after the function returns and before anything is uploaded, so an invalid payload fails the job with no upload slot requested and no result posted. Both exported from the package root.
- **Packaged schemas** (`src/yggdrasil_processor/schemas/`): `common/v1`, `annotation/payload-v1`, `annotation/selectors-v1` and every `types/*/body-v1`, copied byte for byte from `specs/` by `specs/scripts/gen.ts` (`copySdkSchemas`, part of `make gen`, so CI's drift check covers them). `tests/test_payloads.py` checks the installed copies equal the contracts, that every built-in type is known, and runs every body fixture of `specs/fixtures/types/*/body-v1` through `validate_payload` with the contracts' verdict.
- **Resumed downloads** (`runner._Run.download`, `client.Storage.download(url, start)`): after a dropped connection or a retryable storage answer the runner sends `Range: bytes=<received>-`, at most `download_retries` (5) times per asset with backoff. The `AssetDecryptor` and the SHA-256 keep their state, so each YGG1 chunk is still authenticated whole; a 206 must start at the byte asked for (`Content-Range`), a 200 restarts the asset (file truncated, fresh decryptor), and bytes beyond the lease's size are refused. Blocks are read as they arrive (`aiter_bytes()` without a size), so a drop loses nothing already received.
- **Concurrency** (`Runner(jobs=1, transfers=4, download_retries=5)`; CLI `--jobs` / `YGG_PROCESSOR_JOBS`, `--transfers` / `YGG_PROCESSOR_TRANSFERS`, 1–64): `run()` keeps up to `jobs` jobs in flight, each under its own lease, heartbeats and log flusher; it claims only when a slot is free, a job that raises (a trust failure on refresh) stops claiming and is raised once the others finish, and a cancellation (second signal) cancels the jobs in flight. `refresh()` is serialized by a lock (one writer of the trust file). Within a job, downloads, the sealing of a batch's outputs (threads) and every PUT or multipart part go `transfers` at a time (`_Run.parallel`, which cancels the rest on the first failure and closes coroutines that never started).
- **Packaging:** `pyproject.toml` has classifiers, keywords and `license-files = ["LICENSE"]` (a copy of the repository's AGPL text in `sdk/python-processor/LICENSE`); `__version__` comes from the installed metadata (`0.0.0` from a bare source tree). `.github/workflows/sdk-release.yml`: on `sdk-v*` tags it sets the version from the tag (`uv version --package yggdrasil-processor --frozen`), builds the sdist and wheel twice with `SOURCE_DATE_EPOCH` = the commit time and checks the second build against the first's `SHA256SUMS`, `pip install`s the wheel on Python 3.10 and 3.14, runs `ygg-processor --help`, `ygg-export-worker --help`, checks `--version` equals the version and runs `test_payloads.py` against the installed wheel (`python -I`), uploads `sdk-dist` (with `SHA256SUMS`), then the `publish` job (GitHub-hosted, environment `pypi`, `id-token: write` only there) checks the sums and runs `uv publish --trusted-publishing always`. Pull requests touching the SDK, its schemas' sources or `uv.lock` run the build job as the dry run. `ci-sdk.yml` now also runs on `specs/annotation`, `specs/common` and `specs/types`.
- **Docs:** SDK README (PyPI install, `--jobs`/`--transfers`, resume, validation, the release section, the schema copies), `processor-sdk.mdx` (PyPI install, source install as the alternative), `docs/architecture.md` §12.
- **Tests:** `apps/api/tests/test_processor_sdk.py` +3 against the real API and Garage: an invalid payload (a label that is not a local ID, changed after `add_labelmap`) fails the job with no outputs and no upload log line; a download cut twice mid-chunk (a transport wrapper cutting real Garage responses at 100 000 and 150 000 bytes of a ~290 KB noisy NIfTI) resumes with `bytes=100000-` and `bytes=250000-` (both 206) and hands the function the uploaded plaintext; two jobs run at once under `jobs=2` (each function waits for the other at a barrier and runs 6 s, past the 4 s leases). SDK `tests/test_robustness.py` (11, fake API: refusal at `add_annotation`, failure before any upload, resume with and without Range support, bounded resumes, a tampered resumed byte fails, two jobs at once with heartbeats on both leases, one at a time by default, parallel multipart parts out of order, bounds, a trust failure in one job), `test_payloads.py` (3). The fake API serves Range requests, can cut bodies (`cuts`), ignore ranges, and assembles parts in any order. Existing tests used `{"value": …}` bodies for the `ygg.value.text@1` output; they now write `{"text": …}`.

**Verification** (this session)

- `make check`: green (pytest 1289 passed, 7 skipped; Vitest web 416, cornerstone 102, the other suites unchanged; lint, typecheck). `make gen` (specs): no drift.
- SDK suite on Python 3.10, 3.11, 3.12, 3.13 and 3.14 (`uv run --isolated --no-project --python 3.x --with "./sdk/python-processor[volumes,export,parquet]" --with pytest pytest sdk/python-processor/tests`): 484 passed, 1 skipped on each.
- `uv run pytest apps/api/tests/test_processor_sdk.py`: 9 passed (6 earlier, 3 new).
- The release workflow's build steps run locally (same commands): two builds identical (`sha256sum --check` OK for the sdist and the wheel), the wheel pip-installed on 3.10 and 3.14, `ygg-processor --help` and `--version`, `ygg-export-worker --help`, `test_payloads.py` against the installed wheel (3 passed each); with `uv version --frozen 1.2.3` the built wheel reports `1.2.3`. actionlint 1.7.12 (the security workflow's image): clean; `scripts/check-workflows.ts`: 10 workflows pinned.

**Deviations and decisions**

- **The download-cut acceptance test lives in both suites**: the real one against Garage in `apps/api/tests/test_processor_sdk.py` (a transport wrapper drops the connection), and the fake's variants (storage ignoring ranges, bounded retries, tampering) in the SDK suite.
- **Unknown annotation types fail the job** rather than skipping validation: every type is built in (`specs/types/`), and a processor should not post what it cannot check. A future type needs a newer SDK.
- **The publish job runs on GitHub-hosted `ubuntu-latest`** (like `release.yml`), the build job on `vars.RUNNER`; the OIDC token is granted only to the publish job.
- **No project URLs** in the package metadata: the repository is private and `YGG_SITE_URL` is not set yet; add `[project.urls]` before the first upload (owner).
- The export worker's reads already use bounded Range windows (WP-54d), so its resume is unchanged.

**Follow-ups**

- **Owner:** create the PyPI project's trusted publisher (repository, workflow `sdk-release.yml`, environment `pypi`), create the `pypi` environment in the repository settings (optionally with required reviewers), add `[project.urls]`, then push `sdk-v0.1.0` (or the version chosen). Until then the README's `pip install yggdrasil-processor` does not resolve; the source install is documented next to it.
- The Docker template and the export worker image still install the SDK from the repository (they build from the checkout, which keeps them on the same commit).
- `--jobs` greater than 1 runs synchronous functions in parallel threads: a function with global state (a model loaded once and not thread-safe) must guard it; the README says so.

**Gotchas**

- `aiter_bytes(size)` buffers up to `size` bytes before yielding, so bytes received before a drop would be lost and the resume offset wrong; the download loop reads blocks as they arrive.
- `deploy/docker/api.Dockerfile` and `export-worker.Dockerfile` copy the SDK's `pyproject.toml`, `README.md` and now `LICENSE` before its sources: a new file the package metadata names must be copied there too (the smoke job caught the missing `LICENSE`).
- Never edit `src/yggdrasil_processor/schemas/`: `make gen` rewrites it from `specs/`.
- `python -I -m pytest` in the release workflow keeps the source tree off `sys.path`, so the payload tests check the installed wheel.
