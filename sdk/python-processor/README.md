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
2. **Registration.** A project admin registers the processor with its `descriptor.json` and the public keys. The admin's client signs the registration; the server returns the registration ID and a token once.
   - The web UI for this is WP-31.
   - On the development seed, `node scripts/processor.ts register` does it as the seed's admin.
3. **Check.** `ygg-processor check` verifies the registration and the log without claiming a job.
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
| Trust state | `--state` | `YGG_PROCESSOR_STATE` | `<keys>.trust.json` |
| Working directory | `--work-dir` | `YGG_PROCESSOR_WORK_DIR` | the system's temporary directory |
| Claim wait (0–60 s) | `--wait` | `YGG_PROCESSOR_WAIT` | 30 |
| Function | positional | `YGG_PROCESSOR_FUNCTION` | required for `run` |

Exit codes: 2 for configuration errors, 3 when the log, the registration or the epoch does not verify, and 4 for an API error.

## What the SDK checks

Nothing is decrypted or sealed before these checks pass (processor API §2):

- **The signed log.** It is replayed from `seq` 1 on start and whenever a lease names another epoch or manifest version.
  - The first contact pins the project's root (trust on first use). The trust state file keeps the root and the furthest head seen.
  - A changed root, a log shorter than the pinned head, or a different record at the pinned head is refused.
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
- **Progress and cancellation.** `job.log(message, level, progress)` sends encrypted log lines. `job.cancelled` (or `job.check()`, which raises) tells a long function to stop: the job was cancelled or its lease lost, and outputs are discarded.
- **Failures.** An exception fails the job with its type and message, sealed for the project's members.

## Docker

`docker/Dockerfile` is the template: the SDK, one processor directory (module, `descriptor.json`, optional `requirements.txt`) and `ygg-processor run` as the entry point. Build it from the repository root; its header shows the build and run commands. Keep the trust state on a volume (`/state`), so the pinned log survives restarts.

## Examples

- `examples/threshold`: labels every voxel above a threshold. It is the CPU processor that `apps/api/tests/test_processor_sdk.py` drives end to end.
- `examples/totalsegmentator`: the reference processor. Its README has the manual test.

## Development

- `uv run pytest sdk/python-processor/tests` runs the SDK tests. They use an in-memory API (`tests/fake_api.py`), so they need no server; CI runs them on Python 3.10 to 3.14.
- `uv run pytest apps/api/tests/test_processor_sdk.py` runs the runner against the real API, database and storage (after `make dev-up`).
