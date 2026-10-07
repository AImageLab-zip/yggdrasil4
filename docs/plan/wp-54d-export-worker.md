# WP-54d · Export III: the streaming export worker and the native archive

- **Status:** done-with-followups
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

**What exists**

- **SDK** (`sdk/python-processor/src/yggdrasil_processor/export/`, extra `export`, console script `ygg-export-worker descriptor | check | run`): `zipstream.py` (`ZipStream`, a streaming ZIP64 writer: data descriptors, UTF-8 names, stored originals, deflated generated files, fixed timestamps, reproducible bytes), `sinks.py` (`HostSink`: chunk URLs bound to length and SHA-256, at most four chunks buffered, `parts/{n}:complete`; `DirectorySink` for `worker`; `HashSink` for replays), `native.py` (`Parameters`, `Names`, `annotation_document`, the dataset card's Markdown), `worker.py` (`ExportWorker`, `WorkerSettings`), `api.py` (`ExportApi`), `cli.py`, and `export-worker.json`, the descriptor admins register byte for byte. `cli.Config.from_args` takes an environment prefix (`YGG_EXPORT_WORKER_*`) and a default descriptor. Architecture §18 "As built in WP-54d" describes the pipeline.
- **Contracts** (Unreleased in `specs/README.md`): `specs/export/native-v1.md`; schemas `export/manifest-v1`, `export/dataset-card-v1`, `export/parameters-v1`, `export/api/manifest-version-v1`, each with fixtures; `export/api/lease-v1` gains optional `limits` and `project`; `processor/api/lease-v1` entity objects an optional `deidReceipt`. `api-v1.md` and `processor/api-v1.md` updated.
- **API:** settings `YGG_EXPORT_PART_MAX_BYTES` (50 GiB) and `YGG_EXPORT_PART_MAX_ENTRIES` (100,000), sent in every export lease with the project's slug and title (`exports/api.py`; `deploy/compose.yml`, `.env.example`); series inputs carry `deidReceipt` (`processors/api.py`, jobs too); `GET /v1/processors/{id}/exports/{eid}/manifests/{version}?lease=` (`processor_get_export_manifest`, in the authz sweep).
- **Tests:** `sdk/python-processor/tests/test_export.py` (18, with `fake_export_api.py`; `fake_api.FakeApi` gained `entry_id`): zip validity and reproducibility, a 4 GiB + 16 MiB entry written sparsely and read back (about 3 s), parameters, names, host export, parts cut by entries and kept across leases, a kept part that differs, cancellation, lost lease, wrong root, damaged ciphertext, bad parameters, `worker` destination and purge, retries, Range windows, the CLI. `apps/api/tests/test_export_worker.py` (8 + 1 opt-in): every acceptance item against the real stack.

**Verification** (this session)

- `make check`: green (pytest 1222 passed, 7 skipped, the new files included; specs 372; every pnpm suite).
- `make gen`: no drift.
- SDK suite on Python 3.10 and 3.14 locally (442 passed, 1 skipped); CI runs 3.10–3.14.
- Acceptance, `apps/api/tests/test_export_worker.py` against Postgres and Garage:
  - **Selective export:** 4 patients, tasks `lesion` and `mask` with 3 labels; an export of 2 patients, `mask`, `tumour`, accepted only: the zip's names and `manifest.json`'s files are exactly the expected set (originals byte-identical, masks under `annotations/assets/`), single part, every file's size and SHA-256 as listed; the card validates and carries the attribution.
  - **Valid zip:** every downloaded part passes `zipfile.testzip` and `unzip -t` (7z otherwise), its SHA-256 matches the link's index; `manifest.json` and `dataset-card.md` are in part 1. ZIP64: always on (every entry has ZIP64 fields, a "lowered threshold" of 0), plus `test_an_entry_over_4_gib` in the SDK suite (zipfile and `unzip -l`).
  - **Bounded memory** (the worker as a subprocess against the app on a real port; peak RSS read as `VmHWM`): 4 GiB (16 × 256 MiB, default 64 MiB chunks, `YGG_PERF=1`): **314 MiB in 36 s**; CI: 256 MiB with 8 MiB chunks, **145 MiB**, budget 192 MiB.
  - **Recovery:** a three-part export (16 entries a part) whose worker dies once its first part is stored, lease expired and requeued: the next lease lists that part, keeps its object (same key and SHA-256), and the archive is complete; parts 2 and 3 are byte-identical to an uninterrupted export of the same inputs, and every data and annotation file is identical in content. **Cancellation** mid-part (after the first chunk URL): nothing under `exports/{project}/{export}/` and no open upload once the purge job ran.
  - **Integrity:** a damaged chunk fails the export with signed details (verified with the worker's Ed25519 key, opened with the epoch key); a grant under another root fails it with no part row and no object.
  - Also: the `worker` destination (archive on disk, sizes and SHA-256 at the host, signed location note, purge after expiry) and older manifest versions through the new route (lease-fenced, 404 for an unknown version).
- Not run: `make e2e` and `make smoke` (no web or deployment change beyond two pass-through settings).

**Deviations and decisions**

- **Part 1 is written last.** The export manifest in part 1 lists every file's SHA-256, which a worker only knows once it has written the other parts, so the order is parts 2 to n, then part 1. In the recovery acceptance the part that survives the kill is therefore part 2, not part 1 (the test kills the worker after its first stored part). A kept part is written again into a hash-only sink (decrypting, not uploading) to recover its files' digests, and must come out byte for byte the same, or the export fails; the alternative, a second decrypting pass over every export to hash first, would double the cost of every export rather than of resumed ones.
- **Part limits come from the lease** (new optional `limits`, always sent by the reference server); the worker's `--part-max-bytes` and `--part-max-entries` only stand in when a lease names none, so every lease of an export cuts the same parts. `partMaxBytes` counts asset ciphertext; a patient, study, series or annotation is one entry, an asset one plus one for its metadata; part 1's own files (manifest, card, project manifests) are not counted.
- **What the worker needed from the server, added additively:** the project's slug and title in the lease (plaintext already, spec §4), series receipts in the inputs (for the card's de-identification profiles), and a lease-fenced route for older manifest versions (annotations name `task@version`). No new column, no new plaintext.
- **Parameters** (`parameters-v1`, closed): `formats` (required), `names` (`ids` | `pseudonyms`), `tasks` (with `labels`), `statuses`, `licence` (`name`, `spdx`, `url`), `card` (`title`, `summary`, `protocol`, `notes`). The worker exports exactly the granted inputs; `tasks` and `statuses` describe the selection for the manifest and the card (the browser filters labels, as arch §18 says). The protocol text travels in the parameters until WP-54g adds project texts as inputs.
- **Annotation documents** are W3C-shaped (`@context`, `id` as `urn:uuid:`, `type: Annotation`, `motivation`, `creator` as `Person` or `Software`, `body` a `Dataset` with `conformsTo` and the decrypted body, `target` with `id`, `kind`, `source` (archive path) and `selector`) with `task`, `status`, `revision`, `provenance` and `assets` beside; no JSON Schema for them (native-v1 §5 shows the shape).
- **Memory budget in CI:** "a 256 MiB version with a proportional budget" is 8 MiB chunks (an eighth of the default) and 192 MiB of peak RSS, which covers the interpreter (about 45 MiB) and four chunks plus the read window.
- **The worker validates the lease's export ID** as a canonical UUID before using it in a path; archive names refuse `..`, absolute and empty segments.

**Follow-ups**

- WP-54e: the bundled service and image run `ygg-export-worker run` (the descriptor is the shipped one; `--output-dir` only for institution-run workers).
- WP-54f: the admin's client seals parameters as `parameters-v1` (`names`, `tasks`, `statuses`, `licence`, `card`) and grants the inputs as the tests' `Rig.start` does; it shows the dataset card's choices.
- WP-54g: tables, NIfTI labelmaps and label filtering inside masks, project texts as inputs; adding formats changes the shipped descriptor's bytes, so existing registrations must re-register (the signed `descriptorSha256`).
- An input deleted after the export started changes the parts that hold it: a fresh lease writes them without it, but a part an earlier lease stored with it no longer comes out the same and the export fails (the admin starts a new one). Rare; acceptable for now.

**Gotchas**

- Peak RSS of a subprocess: read `VmHWM` from `/proc/self/status`; `ru_maxrss` includes the RSS of the forked parent (the test process) and reads about 400 MiB for any child.
- Garage serves `Range` requests as 206; the worker treats a 200 as valid only for a whole-object range.
- `apps/api/tests/test_export_worker.py`'s `rig` fixture publishes manifest version 3 (three labels on `lesion` and `mask`) and deletes its project's `exports/{project}/` afterwards; the bucket is shared with other databases.
