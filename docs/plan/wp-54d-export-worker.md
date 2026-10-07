# WP-54d · Export III: the streaming export worker and the native archive

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (3b. Export)
- **Depends on:** WP-54c
- **Spec:** §6 (annotation model, W3C Web Annotation shape), §14 (contents, dataset card), §17 (attribution); `specs/export/api-v1.md`; `specs/ygg1/README.md` (§3 container, §6.1 grants); `docs/architecture.md` §12, §18

## Goal

`ygg-export-worker` claims exports, decrypts each granted object as a stream, writes a valid ZIP64 archive in numbered parts straight into multipart uploads with bounded memory, survives a lost lease and a cancellation, and produces the Yggdrasil Native Export with a dataset card.

## Inputs from earlier WPs

- **WP-54b, WP-54c:** the worker API (claim, inputs pages, heartbeat, parts with per-part length and SHA-256, complete, fail, purge confirmation), the export-worker descriptor, the small-object type `export-parameters`.
- **Owner decisions on WP-54c** (its handoff notes, "Owner decisions (follow-up)"): the worker's chunks land in the one bucket under `exports/{project}/{export}/…` (no export bucket; the worker never sees a key or a bucket, only the URLs `parts` returns, so nothing changes in the worker API); archive bytes count against the project's **storage quota** shared with its data (`export-quota-exceeded` when a chunk would pass it), so the perf test's project needs a storage quota above its data plus the archive; tests that look for leftovers list `exports/{project}/{export}/` in `ygg-dev`, which other databases share (never list or clean the whole bucket). Downloads with curl already work (`?format=txt`); the worker needs nothing for them.
- **SDK** (`sdk/python-processor`, WP-30 and WP-46 to WP-49): `client.ProcessorApi` and the runner's lease and heartbeat loop, trust (log replay, the root anchor of WP-48, `--tofu`), bound grants, output signatures for failure details, `AssetDecryptor` (push-style streaming decrypt), entity-metadata reading with WP-47's context checks, `labelmap.write_labelmap`. The processor runner decrypts inputs into files; the export worker must not.
- **Payloads:** annotation payloads follow `specs/annotation/payload-v1` and the envelope `annotation/envelope-v1`; the manifest's tasks and labels name what the bodies use.

## Scope

- **Entry point:** `ygg-export-worker` (console script of the SDK distribution, extra `export`), configured like `ygg-processor run` (flags or `YGG_EXPORT_WORKER_*`; the token only from the environment or a file), with the destination options: `host` (default) or `--output-dir` for `worker`. One export at a time per process. Its descriptor (`export-worker.json`) ships with the SDK and lists the formats it writes.
- **Pipeline:** claim → open the parameters → page through the inputs → for each object, stream the ciphertext (Range reads of a bounded window), decrypt chunk by chunk and write the zip entry → cut the zip byte stream into multipart parts (≥ total / 10,000, default 64 MiB, ≤ 4 in flight), each hashed, then uploaded through a URL bound to its length and SHA-256 → complete the archive part → next. Originals are stored, generated files deflated; entries use ZIP64 and data descriptors; the central directory is kept in memory (bounded by the entries-per-part limit). No plaintext touches disk for the `host` destination.
- **Archive parts:** split at `--part-max-bytes` / `--part-max-entries` (from the lease, defaults of §18); the assignment of objects to parts is a pure function of the ordered inputs and the limits, so a new lease skips the parts the server lists as complete and restarts the unfinished one (aborting its upload).
- **Heartbeats and progress:** objects and bytes done, of the totals, every quarter of the lease; `cancelled` aborts the open upload and stops; a lost lease (409) drops the export without failing it; exceptions fail it with signed, sealed details.
- **Native layout** (contract `specs/export/native-v1.md` and `specs/export/manifest-v1.schema.json`, minor release):
  - `manifest.json`: format version, the export ID and time, the project slug and title, the manifest versions used, the selection summary (counts; tasks, labels and statuses chosen), every file with its part number, size and SHA-256;
  - `project/manifest-v{n}.json`: the exact manifest documents;
  - `data/{patient}/{study}/{series}/…`: de-identified originals, named from their decrypted metadata (pseudonym codes when the parameters say so, IDs otherwise), with each entity's decrypted metadata as JSON next to it;
  - `annotations/{task}/{annotation id}.json`: W3C Web Annotation-shaped JSON (body, target, creator as user or processor ID, status, revision, provenance), and derived assets referenced by them under `annotations/assets/`;
  - `dataset-card.md` and `dataset-card.json`: counts, modalities, de-identification profiles (from the series receipts), the annotation protocol (the tasks and labels exported; the protocol text when it was granted), the licence from the parameters, and the "Yggdrasil by AImageLab" attribution; part 1 holds the manifest and the card.
- **The `worker` destination:** the same stream into files under `--output-dir/{export id}/`; complete reports sizes and SHA-256s and a sealed location note; the worker polls its exports and deletes local archives that expired or were revoked, then confirms (`…:purged`).
- **Tests** in the SDK suite (fake API) and in `apps/api/tests` against the real stack (grants made with the Python crypto, the worker run in-process).

## Out of scope

Tables, NIfTI labelmaps and label filtering inside masks (WP-54g; this WP exports labelmap assets as stored). The bundled service and image (WP-54e). UI (WP-54f).

## Acceptance

- **Selective export:** a project with 4 patients, 2 tasks and 3 labels; an export of 2 patients, 1 task and 1 label, accepted only: the archive's file list is exactly those patients' selected originals and the matching annotations (an API test comparing the archive's `manifest.json` and the zip's central directory with the expected set; nothing else present).
- **Valid zip:** Python's `zipfile` and `unzip -t` (or `7z t`) accept every part, ZIP64 included (one test forces ZIP64 with an entry over 4 GiB of sparse synthetic data or a lowered threshold, recorded); each part's SHA-256 matches the one stored; `dataset-card.md` and `manifest.json` are in part 1 and the card carries the attribution.
- **Bounded memory:** a synthetic export of at least 4 GiB (opt-in, `YGG_PERF=1`) completes with the worker's peak RSS under 512 MiB, measured and recorded in the handoff notes with the duration; CI runs a 256 MiB version with a proportional budget.
- **Recovery:** killing the worker after part 1 of a 3-part export and letting the lease expire: the next lease keeps part 1 and the final archive is complete and identical in content. A cancellation mid-part leaves no objects behind under `exports/{project}/{export}/` once the server's deletion has run.
- **Integrity:** a corrupted ciphertext chunk fails the export with signed details; a grant that does not open (wrong root) fails it before anything is uploaded.
- SDK suite on Python 3.10–3.14; `make check` green; `make gen` no drift.

## Handoff notes

*Written by the session that executes this WP.*
