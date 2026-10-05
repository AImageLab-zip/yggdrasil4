# WP-30 · Processor SDK and reference processors

- **Status:** done-with-followups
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

**What exists** (`sdk/python-processor`, distribution `yggdrasil-processor` 0.1.0; `README.md` is the author's guide)

- **`yggdrasil_processor` modules:**
  - `crypto`: `AssetDecryptor` (push-style streaming decrypt: `update(block)` → authenticated chunk plaintexts, `finish()`; optional `length` checked against the header first, `on_header` to check epoch and key mode) and `decrypt_asset_stream(key, id, source)` over it (the WP-02 follow-up).
  - `labelmap` (standard library only): `Geometry` (`from_json`/`to_json`, `ras_affine`, `same_as` with the §6 tolerances), `write_labelmap(geometry, voxels, "uint8"|"uint16")` and `read_labelmap(data, target?)` (sform, else qform, else pixdim; `LabelmapError` codes `format`, `datatype`, `geometry`). Its NIfTI bytes are identical to `@yggdrasil/cornerstone/labelmap`'s `labelmapNifti`.
  - `volumes` (extra `volumes`: numpy, nibabel, pydicom): `load_series(series)` → `Volume(data[i, j, k], geometry)` (one NIfTI asset, or single-frame DICOM sorted along the normal, rescaled), `labelmap_bytes(geometry, mask)`, `to_nifti(volume, path)`, `aligned(image, geometry)` and `read_aligned(path, geometry)` (refuse files off the geometry).
  - `keys`: `ProcessorKeys` (`generate`, `save` 0600 refusing to overwrite, `load` checking the public keys, `public_keys()` in the registration's shape).
  - `client`: `ProcessorApi` (every processor endpoint, retries on transport errors, 429 and 5xx with jittered backoff; `ApiError.slug`), `Storage` (presigned GET/PUT), `retrying`, `Backoff`.
  - `trust`: `Pin` (the trust file: project, root, furthest head), `sync_log` (replay from seq 1; TOFU, then refuses a changed root, a rolled-back log or another record at the pinned head) and `check_context` (own `processor` record active with these keys, the context's entry and access, the SHA-256 of the exact descriptor bytes; the current epoch record and key); `TrustError`.
  - `job`: `Job` (targets, `entities`, `assets`, `annotations`, `parameters` with top-level defaults, `parameters_hash`, `output_tasks`, `task(output)`, `log`, `progress`, `cancelled`, `check()`, `add_asset`, `add_annotation`, `add_labelmap` checking the task's labels), `Entity`, `Asset` (decrypted file `path`, `meta`), `Annotation`, `JobCancelled`.
  - `runner`: `Runner(function, processor_id=, token=, keys=, descriptor=, state_path=, api=httpx2.AsyncClient, storage=?, work_dir=?, wait=)`, `refresh()`, `run(max_jobs=)`, `stop()`, `handle(lease)`.
  - `cli`: `ygg-processor keygen | public-keys | check | run [module:function] [--once]`, settings from flags or `YGG_PROCESSOR_{URL,ID,TOKEN,TOKEN_FILE,KEYS,DESCRIPTOR,STATE,WORK_DIR,WAIT,FUNCTION}`; exit codes 2 (configuration), 3 (trust), 4 (API).
- **Examples** (`sdk/python-processor/examples/`): `threshold` (`threshold.py`, `descriptor.json` equal to the spec fixture) and `totalsegmentator` (`totalseg_processor.py`, `descriptor.json`, `Dockerfile`, `README.md` with the manual test). **Docker template:** `sdk/python-processor/docker/Dockerfile` (build from the repository root; `.dockerignore` is new).
- **`scripts/processor.ts`** (development only, needs `make seed`): `register` (a manifest version with the processor entry and a labelmap task per labelmap output, the signed registration, the token; wraps the epoch key for full-project access), `series`, `job` (series targets: grants for the series and its complete source assets, parameters), `status` (decrypted log lines, failure and results). `scripts/seed/project.ts` now holds what `seed.ts` and it share (`person`, `Project` with `epochKeys()`, the servers).
- **Tests:**
  - `apps/api/tests/test_processor_sdk.py` (6, the acceptance end to end against the real API, Postgres and Garage): an encrypted oblique left-handed NIfTI series written by a member client, the threshold example registered with SDK keys, a job with grants and parameters; the `Runner` claims it in process; the proposal's payload and mask decrypt, nibabel reads a uint8 NIfTI with sform = qform = the input affine and exactly the voxels above the threshold, the SDK's §6 reader agrees, the log lines decrypt, a re-run supersedes the proposal. Also cancellation mid-function (4 s leases), a failing function (sealed details), invalid parameters, an epoch rotation mid-job (re-sealed to epoch 2), and the trust refusals (descriptor, keys, root, rollback, rewrite, removal).
  - `sdk/python-processor/tests` (on Python 3.10–3.14 in CI): `test_runner.py` against `fake_api.py` (an in-memory API that signs a real log: per-job and full-project end to end, defaults and multipart uploads, async functions, failure, cancellation, lost lease, epoch change, retries, stop, trust refusals), `test_cli.py`, `test_keys.py`, `test_labelmap.py`, `test_volumes.py` (NIfTI, shuffled oblique DICOM, the threshold example), streaming decrypt (`test_crypto_vectors.py` streams every vector; 200 MiB under 16 MiB peak), and `test_labelmap_interop.py` (the web app's reader reads SDK labelmaps and its writer produces the same bytes; run by the `interop` CI job).

**Verification**

- `make check` green: pytest 767 passed and 1 skipped (6 new end-to-end tests in `apps/api`, the rest of the new SDK tests in `sdk/`); Vitest specs 300, crypto 181, web 139, cornerstone 45 and every other suite unchanged. `make gen`: no drift. `uv lock --check` clean.
- `make e2e`: 41 passed (the seed refactor and the cornerstone error classes touch what it runs).
- The SDK tests passed locally on Python 3.10, 3.12 and 3.14 with the `volumes` extra (239 passed, 1 skipped).
- Manual runs against `uvicorn` on a fresh seed (database `ygg_wp30`): `scripts/processor.ts register` + `job` + `ygg-processor run threshold:process --once` labelled 1040 voxels above 300 HU on the seed's DICOM CT (the spine) and posted a `threshold-mask` proposal; the same through the template image (`docker/Dockerfile`, threshold 100: 1764 voxels). The TotalSegmentator image (built with `--build-arg TASKS=total_fast`, 4.2 GB) ran `--fast` on the CPU in about 15 s on the synthetic CT and posted a proposal aligned with the series (`aligned()` passed; it found "liver" and "kidney_right" in a phantom with no anatomy, as expected of synthetic data). The first image build failed at run time (`torchvision::nms`: torchvision came from PyPI against CPU torch) and reported a sealed failure; the Dockerfile now installs both from the same index.

**Deviations and decisions**

- **The CI end-to-end test is a pytest** in `apps/api/tests` (in-process API over ASGI, real database and storage), not a Playwright spec: the WP asks for a job created by a test member client and a proposal read through the API, which needs no browser. "Seed project" is a project built like the seed (`lab` with the seed's manifest) plus a real encrypted NIfTI series; `scripts/processor.ts` covers the actual `seed-demo`.
- **`ygg-admin dev-processor-result` stays, and the labelmap E2E keeps using it** (a WP-29b follow-up asked for the swap): that spec needs a proposal of a given shape (the anterior marker only, value 5) on an in-browser upload, which a threshold cannot produce. WP-31's E2E (register → manual run → proposal accepted) is where the threshold processor enters the Playwright suite.
- **Log `seq` starts at the lease's claim time in microseconds** rather than 0 (architecture §12): with 0-based numbers, lines of a second lease of the same job would be dropped as repeats.
- **Plaintext inputs live in files** under the per-job working directory (deleted with the job), so tools such as TotalSegmentator can read them; the SDK README says to run processors on machines trusted with the data.
- **The descriptor file is required** (`--descriptor`): the processor checks its bytes against the signed registration.
- **The manifest from the context is not verified** against the log's manifest hash (the context carries parsed JSON, not the exact bytes); it only names task labels and refs, which the server checks again on results.
- **TotalSegmentator** writes one labelmap with the structures the bound task defines as labels (class names as label IDs) and turns usage statistics off in its configuration.

**Follow-ups**

- **WP-31:** the threshold processor in the E2E suite: `ygg-processor keygen`, the registration from the UI (the descriptor file's exact bytes are what the record must hash), then `uv run ygg-processor run threshold:process --once` (from `sdk/python-processor/examples/threshold`) against the E2E API on :8180; then retire `dev-processor-result` and replace `FreshProject.propose` in `apps/web/e2e/labelmap.spec.ts`, or keep it for its specific proposal. Mirror `processors.inputs.collect` for grants (`scripts/processor.ts job` does the series level). Log lines' `seq` are large numbers (above).
- **SDK:** multi-frame DICOM and NRRD in `volumes.load_series`; validating annotation payloads against the type's body schema; resuming interrupted downloads with Range requests; concurrency within one process; publishing the package (it is installed from the repository).
- **TotalSegmentator:** a GPU image build and run were not tried; neither was the default build (`TASKS="total_fast total"`) nor a real CT. Other TotalSegmentator tasks (MR, other ROIs) would be separate descriptors.

**Gotchas**

- Local databases seeded before WP-19 have series metadata without `geometry`: `load_series` refuses them ("has no volume geometry"). Use a fresh database (`YGG_DATABASE_URL` and `YGG_SEED_DIR` pointing elsewhere work for `make seed` and `scripts/processor.ts`).
- Node's type stripping rejects TypeScript parameter properties, so `LabelmapFileError` and `VolumeFileError` now declare `code` as a field (the interop script imports `labelmapFile.ts` directly).
- nibabel's calls are partly untyped: the SDK and tests bind it as `nib: Any`.
- `ygg-processor run` inside Docker needs `--user "$(id -u):$(id -g)"` to read a 0600 keys file mounted from the host.
