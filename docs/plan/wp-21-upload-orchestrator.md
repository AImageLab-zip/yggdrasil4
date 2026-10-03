# WP-21 · Upload orchestrator

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-11, WP-13b, WP-19
- **Spec:** §4 ("patient identity never enters the platform"), §7 (upload steps 1, 6 and 7); `docs/architecture.md` §4.7, §8

## Goal

The format-independent upload flow: select files, assign pseudonyms, fill clinical forms, then encrypt and upload in parallel. Format specifics plug in through modality ingest (WP-22). (G1 replaced the dependency on WP-16 with WP-19: the flow reads the manifest, which templates and the seed already provide, and writes `entity-meta-v1`.)

## Inputs from earlier WPs

- Upload API (WP-11): create patients, studies and series with client UUIDv7 IDs and `encMeta` at the current epoch (creates are idempotent: same ID and parent → 200); `POST …/assets` takes up to 1000 slots and returns a presigned PUT, or from 64 MiB a multipart upload with `partSize` and part URLs; asking again re-issues URLs; `POST …/assets/{id}/complete` per asset. Send `chunkSize: 65536`; PUT parts of exactly `partSize`; on 422 `size-mismatch` ask for a slot again. Errors: `quota-exceeded`, `stale-epoch` (re-derive under the new epoch), `upload-incomplete`.
- The slot size is the container length `37 + L + 16·n` (`containerLength`); `encryptAsset` streams chunks and holds one at a time (WP-02).
- The series receipt goes in `deidReceipt` at creation or by `PATCH …/series/{id}`; the API validates it against `specs/deid/receipt-v1` (WP-17).
- Writers need `data.upload` (admins, and annotators with `canUpload`), scoped to their site; projects must be `active`.
- WP-19: `entity-meta-v1`, the index (to match re-uploads to existing patients) and the worker's object-key operations. WP-13b: `FieldRenderer` for clinical forms.

## Scope

- **Upload page** generated from the manifest:
  - drag and drop, a file picker and a folder picker;
  - site choice for admins (uploaders are fixed to their site);
  - a progress view with per-series status.
- **Worker pool** for parse, de-identification and encryption; streaming with bounded memory.
- **Pseudonyms:**
  - assignment UI;
  - a **local mapping file** (real ID → pseudonym) that the user can download, and import on later uploads so re-uploads match existing patients. It never leaves the device.
- **Clinical forms:** entry with `FieldRenderer`, stored in the patient's `enc_meta`. Forms-only patients work without files.
- **Encrypted upload:** parallel, with retry and backoff, multipart for large assets. Completion stores the de-identification receipts on each series. Cancellation is clean.
- **Reusable upload client** (`slot → PUT or parts → complete`) that WP-28 uses for labelmaps.
- **Ingest seam:** a stub modality ingest for tests; WP-22 provides the real ones.

## Out of scope

Format parsing, grouping, the review screen (WP-22). Triggering processors on upload (WP-31).

## Acceptance

- E2E: upload fixture files through the stub ingest, end to end against Garage, including one multipart asset (lower the threshold through settings in the E2E env).
- An interrupted upload retries or resumes without duplicates.
- A network assertion proves the mapping file content never leaves the browser.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
