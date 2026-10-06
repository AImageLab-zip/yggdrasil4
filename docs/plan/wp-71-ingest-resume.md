# WP-71 · Ingest cost and resume

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: ingest and de-identification)
- **Depends on:** WP-70
- **Spec:** §7; `docs/architecture.md` §3 (Ingest seam), §4.7, §8

## Goal

Large uploads read each file once, show progress while scanning, and survive a reload: re-selected files continue where they stopped instead of becoming new series.

## Inputs from earlier WPs

- WP-22: each DICOM file is read whole at scan and de-identified twice (review and prepare), and there is no scan progress callback; fine at MVP sizes.
- WP-21, WP-22: re-uploaded files after a reload become new series; they should be matched by their remapped UIDs. Resume lasts only for the page's lifetime.
- WP-39: pending assets belong to their creator, and abandoned ones are swept after a day.
- WP-43: Lock terminates ingest workers; the upload resumes after unlocking by re-reading files.

## Scope

- Scan reads only what grouping needs (DICOM header up to pixel data), reports progress per file, and de-identification runs once per file (the review uses the same result or a header-only pass).
- Matching: after a reload, re-selected files map to existing series and assets by remapped UIDs (DICOM) or by a content hash of the de-identified bytes (other formats), and only missing assets are uploaded.
- Resume state (which assets are done) is kept encrypted in the draft store, so a reload or a crash continues the upload once the files are selected again.

## Out of scope

The `ygg` CLI (Phase 2).

## Acceptance

- Vitest: the scan reads at most the header bytes of a large DICOM fixture; the de-identification count per file is one.
- E2E: start an upload of several series, reload mid-way, select the same folder again: no new series appear and only the remaining assets upload; the same after a crash (CDP `Page.crash`).
- `YGG_PERF=1` perf spec: upload time of the 150 MiB CT is not worse than WP-37's 12.5 s on the same machine (report both numbers).
- `make check` and `make e2e` are green.

## Handoff notes

*Written by the session that executes this WP.*
