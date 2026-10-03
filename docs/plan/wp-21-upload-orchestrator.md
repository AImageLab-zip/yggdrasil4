# WP-21 · Upload orchestrator

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-11, WP-13, WP-16
- **Spec:** §4 ("patient identity never enters the platform"), §7 (upload steps 1, 6 and 7); `docs/architecture.md` §4.7

## Goal

The format-independent upload flow: select files, assign pseudonyms, fill clinical forms, then encrypt and upload in parallel. Format specifics plug in through modality ingest (WP-22).

## Scope

- **Upload page** generated from the manifest:
  - drag and drop, a file picker and a folder picker;
  - a progress view with per-series status.
- **Worker pool** for parse, de-identification and encryption; streaming with bounded memory.
- **Pseudonyms:**
  - assignment UI;
  - a **local mapping file** (real ID → pseudonym) that the user can download, and import on later uploads so re-uploads match existing patients. It never leaves the device.
- **Clinical forms:** entry with `FieldRenderer`. Forms-only patients work without files.
- **Encrypted upload:** parallel, with retry and backoff. Completion stores the de-identification receipts on each series. Cancellation is clean.
- **Ingest seam:** a stub modality ingest for tests; WP-22 provides the real ones.

## Out of scope

Format parsing, grouping, the review screen and thumbnails (WP-22). Triggering processors on upload (WP-31).

## Acceptance

- E2E: upload fixture files through the stub ingest, end to end against Garage.
- An interrupted upload retries or resumes without duplicates.
- A network assertion proves the mapping file content never leaves the browser.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
