# WP-22 · Modality ingest and review screen

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-18, WP-21
- **Spec:** §5 (accept rules, ingest pipeline, initial catalog), §7 (upload steps 2–5), §11 (sequences, timepoints, required series)

## Goal

Real ingest for the MVP modalities, plus the review screen where the uploader confirms what was removed and flagged.

## Scope

- **New packages:**
  - `plugins/modality-volume`: DICOM CT, MR, CBCT and PT, plus NIfTI and NRRD;
  - `plugins/modality-image2d`: DICOM CR, DX, MG, IO and PX, plus PNG and JPEG.
  - Each provides its descriptor, accept rules and worker ingest.
- **Grouping:** files are parsed and grouped into patients, studies and series.
- **Assignment:**
  - series → manifest sequence (for example T1, T1c, T2, FLAIR);
  - study → timepoint;
  - a `requiredSeries` check that warns when a series is missing.
- **Normalization:** DICOM is kept as instances, one asset each (unless WP-12 recommended otherwise). Geometry follows `specs`.
- **Thumbnails:** generated and uploaded as encrypted assets.
- **De-identification** through `@yggdrasil/deid`, plus the risk flags.
- **Review screen:** per file, what was removed, the flags and the receipt. Flagged series need an explicit confirmation, or can be excluded.

## Out of scope

Viewers (WP-23, WP-24).

## Acceptance

- E2E: drop a synthetic multi-sequence MRI study → grouped, assigned, reviewed, uploaded.
- A missing required series shows a warning.
- A flagged series cannot be uploaded without confirmation.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
