# yggdrasil-processor

The Python SDK for Yggdrasil 4 processors (spec §10, `specs/processor/api-v1.md`). A processor is one function that takes a `Job`. The SDK claims jobs, verifies the project's signed log, decrypts the inputs, calls the function, then encrypts, uploads and posts what the function added.

```python
from yggdrasil_processor import Job
from yggdrasil_processor.volumes import labelmap_bytes, load_series


def process(job: Job) -> None:
    for series in job.targets_as("series"):
        volume = load_series(series)  # an [i, j, k] numpy array on the canonical geometry
        mask = (volume.data > job.parameters["threshold"]).astype("uint8")
        job.log(f"{int(mask.sum())} voxels", progress=1.0)
        job.add_labelmap("mask", series, labelmap_bytes(volume.geometry, mask), {1: "foreground"})
```

Python ≥ 3.10. Install with `pip install ./sdk/python-processor`, plus the `volumes` extra (numpy, nibabel, pydicom) for `yggdrasil_processor.volumes`.

## Running a processor

1. **Keys.** `ygg-processor keygen --keys processor-keys.json` writes the private keys (mode 0600) and prints the public keys.
2. **Registration.** A project admin registers the processor with its `descriptor.json` and the public keys. The admin's client signs the registration; the server returns the registration ID and a token once, and the dialog shows the **project root**, the processor's trust anchor.
   - The web UI for this is WP-31.
   - On the development seed, `node scripts/processor.ts register` does it as the seed's admin.
3. **Check.** `ygg-processor check --root <project root>` verifies the registration and the log without claiming a job.
4. **Run.** `ygg-processor run module:function` claims jobs until stopped. `--once` exits after one job.
   - The first SIGINT or SIGTERM stops claiming and lets the current job finish.
   - A second one stops at once; the job's lease expires and the job returns to the queue.

| Setting | Flag | Environment | Default |
| --- | --- | --- | --- |
| API base URL | `--url` | `YGG_PROCESSOR_URL` | required |
| Registration ID | `--processor` | `YGG_PROCESSOR_ID` | required |
| Token | `--token-file` | `YGG_PROCESSOR_TOKEN` | required |
| Keys file | `--keys` | `YGG_PROCESSOR_KEYS` | `processor-keys.json` |
| Descriptor | `--descriptor` | `YGG_PROCESSOR_DESCRIPTOR` | `descriptor.json` |
| Project root (trust anchor) | `--root` | `YGG_PROCESSOR_ROOT` | required unless `--tofu` |
| Trust on first use | `--tofu` | `YGG_PROCESSOR_TOFU=1` | off |
| Trust state | `--state` | `YGG_PROCESSOR_STATE` | `<keys>.trust.json` |
| Working directory | `--work-dir` | `YGG_PROCESSOR_WORK_DIR` | the system's temporary directory |
| Claim wait (0–60 s) | `--wait` | `YGG_PROCESSOR_WAIT` | 30 |
| Function | positional | `YGG_PROCESSOR_FUNCTION` | required for `run` |

Exit codes: 2 for configuration errors (a missing root among them), 3 when the log, the registration or the epoch does not verify, and 4 for an API error.

## What the SDK checks

Nothing is decrypted or sealed before these checks pass (processor API §2):

- **The signed log.** It is replayed from `seq` 1 on start and whenever a lease names another epoch or manifest version.
  - **The trust anchor** (specs/ygg1 §14.2). The log's root, the hash of its genesis record, must be the configured `--root`, which the admin hands over out of band. Otherwise a server could show a newly registered processor a forged log: its own genesis, admin and epoch key, with a copy of the processor's registration. Without `--root` the runner does not start, unless the operator opts in to trust on first use with `--tofu`, which logs a warning.
  - The trust state file keeps the root and the furthest head seen. A pinned root that differs from `--root` is an error, never re-pinned. A log shorter than the pinned head, or a different record at the pinned head, is refused.
  - The trust state's directory must be writable unless `--root` is given: without an anchor, losing the pin on a restart would trust whatever log comes next. With `--root`, losing it is harmless.
- **Grants and wraps.** Keys granted for a job (and its parameters) and full-project wraps use the bound purposes of YGG1 1.1 (`bound-object-key-grant`, `bound-epoch-key`): they open only under the root of the log the processor verified. Inputs that only members write (patients, studies, series) must use `derived` keys.
- **The registration.** The processor's own `processor` record must be active and name these public keys, the context's manifest entry and access, and the SHA-256 of the exact `descriptor.json` bytes the processor runs with.
- **The epoch.** Outputs are sealed only to the current epoch's key, after its record is checked against the log. When the server answers `epoch-mismatch`, the runner reloads and verifies the context, then seals again.

## A job's data

- **Inputs.** Every object the lease lists is decrypted before the function runs: granted keys (per-job access), or keys derived or opened with the epoch keys (full-project access).
  - `job.entities` maps IDs to patients, studies and series, with their `entity-meta-v1` metadata.
  - `job.assets` and `series.assets` are the decrypted files. Their names carry the format's suffix (`.nii.gz`, `.dcm`).
  - `job.annotations` are the required annotations, with their decrypted payloads.
  - `job.parameters` are validated against the descriptor's schema, with its top-level defaults filled in.
- **Plaintext on disk.** Decrypted inputs are written under the working directory, which is deleted when the job ends. Run processors on machines trusted with the project's data.
- **Outputs.**
  - `job.add_asset(target, bytes_or_path)` adds an asset and returns its ID.
  - `job.add_annotation(output, target, body, selector=…, assets=[…])` adds a result.
  - `job.add_labelmap(output, series, nifti, segments)` adds both for a `ygg.segmentation.labelmap@1` output. `yggdrasil_processor.labelmap.write_labelmap` writes the §6 NIfTI from raw voxels, and `volumes.labelmap_bytes` writes it from an array.
  - The SDK encrypts each output under a fresh key sealed to the epoch, uploads it, posts the results (status `proposal` unless the task auto-accepts) and completes the job.
  - Every output is signed with the processor's Ed25519 key (YGG1 1.1 §6.2): assets over their sealed key and container header, result payloads, log lines and failure details over their sealed key and ciphertext, all for the verified project root. Payloads are bound to their target and task, log lines and failure details to their job. Members' clients show an output that does not verify as unverifiable, and it cannot be accepted.
- **Progress and cancellation.** `job.log(message, level, progress)` sends encrypted log lines. `job.cancelled` (or `job.check()`, which raises) tells a long function to stop: the job was cancelled or its lease lost, and outputs are discarded.
- **Failures.** An exception fails the job with its type and message, sealed for the project's members.

## The export worker

`ygg-export-worker` packages a project's exports (spec §14, `specs/export/api-v1.md`): it claims an export, opens the keys an admin granted it, streams every object into numbered ZIP64 parts of the Yggdrasil Native Export (`specs/export/native-v1.md`: originals, metadata, W3C Web Annotation-shaped annotations, the project manifests and a dataset card) and uploads them to the host (`host`) or writes them under `--output-dir` (`worker`). Install with the `export` extra (no further dependencies). Plaintext stays in memory for `host` (chunks of `--chunk-mib`, at most four buffered); `worker` archives are plaintext files on the worker's disk, which it deletes when their exports expire or are revoked.

1. **Keys:** `ygg-processor keygen --keys processor-keys.json`, as for a processor.
2. **Registration:** the admin registers the export worker with the descriptor it ships, byte for byte: `ygg-export-worker descriptor > export-worker.json`.
3. **Check and run:** `ygg-export-worker check --root <project root> …`, then `ygg-export-worker run …` (`--once` exits after one export; signals as for `ygg-processor run`).

| Setting | Flag | Environment | Default |
| --- | --- | --- | --- |
| API base URL | `--url` | `YGG_EXPORT_WORKER_URL` | required |
| Registration ID | `--processor` | `YGG_EXPORT_WORKER_ID` | required |
| Token | `--token-file` | `YGG_EXPORT_WORKER_TOKEN` | required |
| Keys file | `--keys` | `YGG_EXPORT_WORKER_KEYS` | `processor-keys.json` |
| Descriptor | `--descriptor` | `YGG_EXPORT_WORKER_DESCRIPTOR` | the one shipped |
| Project root (trust anchor) | `--root` | `YGG_EXPORT_WORKER_ROOT` | required unless `--tofu` |
| Trust on first use | `--tofu` | `YGG_EXPORT_WORKER_TOFU=1` | off |
| Trust state | `--state` | `YGG_EXPORT_WORKER_STATE` | `<keys>.trust.json` |
| Archives of the `worker` destination | `--output-dir` | `YGG_EXPORT_WORKER_OUTPUT_DIR` | none (such exports fail) |
| Multipart chunk size (MiB, ≥ 5) | `--chunk-mib` | `YGG_EXPORT_WORKER_CHUNK_MIB` | 64 |
| Part limits when a lease names none | `--part-max-bytes`, `--part-max-entries` | `YGG_EXPORT_WORKER_PART_MAX_BYTES`, `…_ENTRIES` | 50 GiB, 100,000 |
| Claim wait (0–60 s) | `--wait` | `YGG_EXPORT_WORKER_WAIT` | 30 |

A cancelled export, or a lost lease, stops it without failing it (the open upload is aborted); any other error fails it with signed details the admins can read. A new lease keeps the parts an earlier one stored.

## Docker

`docker/Dockerfile` is the template: the SDK, one processor directory (module, `descriptor.json`, optional `requirements.txt`) and `ygg-processor run` as the entry point. Build it from the repository root; its header shows the build and run commands, with `YGG_PROCESSOR_ROOT` and a named volume for the trust state (`/state`), so the pinned head survives restarts.

## Examples

- `examples/threshold`: labels every voxel above a threshold. It is the CPU processor that `apps/api/tests/test_processor_sdk.py` drives end to end.
- `examples/totalsegmentator`: the reference processor. Its README has the manual test.

## Development

- `uv run pytest sdk/python-processor/tests` runs the SDK tests. They use an in-memory API (`tests/fake_api.py`), so they need no server; CI runs them on Python 3.10 to 3.14.
- `uv run pytest apps/api/tests/test_processor_sdk.py` runs the runner against the real API, database and storage (after `make dev-up`); `apps/api/tests/test_export_worker.py` does the same for the export worker (`YGG_PERF=1` adds a 4 GiB export under a 512 MiB memory budget).
