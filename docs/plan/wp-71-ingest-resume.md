# WP-71 · Ingest cost and resume

- **Status:** done-with-followups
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

**What exists**

- **Header-only DICOM reads** (`@yggdrasil/deid` `dicomHeaderLength(prefix, size)`, `packages/deid/src/part10.ts`): the offset of the top-level Pixel Data (or Float / Double Float Pixel Data) element, walking the elements before it with `checkPart10`'s bounds checks; `undefined` when the prefix is too short (read more) and for a deflated data set unless whole; throws `DeidError("format")` on a whole file that does not walk. `wrapPart10(file, size)` (`packages/ingest/src/bare.ts`) now takes the whole file's size, so a header prefix of a preamble-less file wraps too.
- **Pipeline** (`packages/ingest/src/pipeline.ts`): `readHeader(index, head?)` reads from the 16 KiB head the accept rules read, then slices ×4 (≥64 KiB) until the header ends, remembering the slice length per file; the scan parses only that; `describe`, the DICOM review (`deidentifyHeader`, `dicomChanges`) and `identify` use the header alone; `prepare` is the one whole read and `deidentifyPart10` per file. NRRD headers are read from their first MiB. Non-DICOM series are keyed `file <path>` (`#<index>` appended on a repeated path).
- **Seam** (`@yggdrasil/plugin-api` `IngestPipeline`): `scan(entries, progress?: MessagePort)` posts each file index when done; new required `identify(series, context)` → remapped SOP Instance UIDs (null for other formats). The stub ingest and `withStub` implement both.
- **Host** (`upload/ingest.ts`): `IngestHost.scan(files, onProgress)` (files routed elsewhere count at routing, the others as their worker posts them), `identify(series, context)`. The upload page shows a `ProgressBar` while scanning (`data-guide="upload-scan-progress"`, "n of N files").
- **Run** (`upload/run.ts`): assets keyed `<series key>#<identity>` (`assetIdentity`: `uid:<remapped SOP UID>` or `sha256:<hex>` of the prepared plaintext); `UploadRun.identities` (index → identity, per page, cleared by `forgetIdentities()` after every scan), `pending` (replaces `abandoned`: assets of batches whose sources are gone, settled with `GET …/assets/{id}` before resuming: complete counts, otherwise tombstoned and redone), `snapshot()` / `UploadRun.restore()`. Every row ID is assigned and saved before the first write; `RunDeps.save` is awaited before each batch upload, `RunDeps.changed` signals completions. `uploadAssets` has `onComplete(id)` (`upload/client.ts`).
- **Kept uploads** (`upload/resume.ts`): `keptUploadId` (mask `0x71`), `encodeKept`/`decodeKept`, `loadKeptUpload`, `forgetKeptUpload`, `keptUploadSaver` (one write at a time, queued saves coalesce, `stop()`). The upload page loads it (`[...KEYED, projectId, "kept-upload"]`) before rendering, opens it stopped with the notice "An upload to this project stopped before it was complete…" (`upload.kept`), shows the file pickers until the files are picked again (Resume disabled meanwhile), offers "Discard this upload" (`data-guide="upload-discard"`), saves completions at most once a second, and deletes the draft when the upload completes. The in-memory Lock path (`interrupted.ts`) still wins in the same tab.
- `docs/architecture.md`: ingest seam (progress port, `identify`), new items "Ingest cost" and "Kept uploads", §4.7 Lock paragraph, §8 upload client (identities, pending settlement).

**Verification** (this session)

- `make check`: green (deid 164 tests incl. `tests/header.test.ts`; ingest 38 incl. `tests/cost.test.ts`; web 439 incl. `upload/resume.test.ts` and the new `run.test.ts` cases; pytest 1305 passed / 7 skipped; lint, typecheck).
- Vitest acceptance (`packages/ingest/tests/cost.test.ts`): three 2048² DICOM slices (8 MiB of pixels each, one preamble-less): the scan reads at most 16 KiB of each and never a whole file, posts every file's index; the review, `describe` and `identify` add at most 48 KiB of reads per file and no whole-file de-identification; preparing calls `deidentifyPart10` exactly once per file (3 in all) and reads each file whole once; `identify` equals each prepared `sopInstanceUid`.
- E2E (`e2e/resume.spec.ts`, real DICOM ingest, 3 MR series × 40 slices): storage PUTs held after the 50th, then (1) `page.reload()`, (2) CDP `Page.crash` and a new tab. The kept upload opens stopped with the notice; picking the same files and Resume completes it: storage PUTs after the interruption = 120 − assets complete on the server at that point; still 3 series rows (those created before among them), 40 assets each, 1 patient, 120 live complete assets; after completion the notice is gone. Both pass (`CI=1 playwright test e2e/resume.spec.ts --retries 0`).
- `CI=1 make e2e`: 141 passed, 3 skipped (opt-in).
- `YGG_PERF=1` perf spec (512² × 300 CT, 150 MiB), this machine: WP-37 recorded **12.5 s**; `main` today **12.37 s / 12.40 s** (two runs); this branch **12.39 s / 12.44 s** (12.1 MiB/s). A first version that saved the draft on every completion took 12.71 s, hence the one-second throttle. Review 1.38 s → 0.26 s; scan 2.26–2.29 s on `main` and 2.25–2.37 s here (the 512 KiB slices were already small; the scan's time is routing and parsing, not reading).

**Decisions and deviations**

- **Matching goes through the kept state, checked against the server**, not a search of the server's rows: plan keys (DICOM by source UIDs, other files by path) give the kept row IDs, and assets are recognized by remapped SOP Instance UID or plaintext hash against the kept complete set; in-flight IDs are settled with the server. A re-upload from another device, or after discarding, still makes new series (as before); matching against the server's decrypted asset metadata was left out (it needs every series' asset metadata of the patient).
- **The kept state holds real patient IDs and source UIDs** (in plan keys), encrypted in the device's draft store, like the plan in memory and the mapping file; never sent.
- **The review is header-only for DICOM**: changes the profile makes to elements after the pixel data (rare: digital signatures, padding) are applied at upload but no longer listed.
- **`identify` is required** in `IngestPipeline` (no third-party plugins exist yet); hosts calling an old worker would get `unknown-method`.

**Follow-ups**

- Non-DICOM files are still read and de-identified whole by the review (and again by `prepare`); a header-only review for NIfTI/NRRD (gzip: inflate the header only) would make large 4D files cheaper.
- Matching re-uploads without a kept upload (another device) by the server's asset metadata.
- The upload tour (WP-77) could mention the scan progress and the kept-upload notice.

**Gotchas**

- `UploadRun.complete` keys are identities now, not indices; use `run.identities` (`<series key>@<i>`) to go from an index to its key, and call `forgetIdentities()` after any rescan.
- `RunDeps.save` must not throw (the page's swallows errors: a locked worker only loses the chance to resume).
- Opening the upload page with a kept upload starts in the stopped phase: an E2E that reuses a project after an interrupted upload must Discard first.
