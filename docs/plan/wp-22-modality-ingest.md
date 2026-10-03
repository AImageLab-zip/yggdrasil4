# WP-22 · Modality ingest and review screen

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-18, WP-21
- **Spec:** §5 (accept rules, ingest pipeline, initial catalog), §7 (upload steps 2–5), §11 (sequences, timepoints, required series)

## Goal

Real ingest for the MVP modalities, plus the review screen where the uploader confirms what was removed and flagged.

## Inputs from earlier WPs

- WP-13 created `plugins/modality-volume` and `plugins/modality-image2d` with their descriptors; this WP adds their accept rules and worker ingest.
- WP-17/18: `@yggdrasil/deid` for every format, the receipt schema and risk flags; the per-patient date shift.
- WP-21: the orchestrator and its ingest seam. WP-19: `entity-meta-v1` (series sequence, study timepoint, asset format and DICOM sort fields).
- Asset granularity: one asset per DICOM instance, one per NIfTI, NRRD, PNG or JPEG file (`docs/architecture.md` §11). Series rows store `modality` (manifest entry ID) and `plugin` (WP-11).
- Patients carry plaintext `completion` flags (JSONB, spec §4); nothing writes them yet.

## Scope

- **Accept rules and worker ingest:**
  - volume: DICOM CT, MR, CBCT and PT, plus NIfTI and NRRD;
  - image2d: DICOM CR, DX, MG, IO and PX, plus PNG and JPEG.
- **Grouping:** files are parsed and grouped into patients, studies and series.
- **Assignment:**
  - series → manifest modality entry and sequence (for example T1, T1c, T2, FLAIR);
  - study → timepoint;
  - a `requiredSeries` check that warns when a series is missing, and writes the patient's `completion` flags (document their keys in spec §4 terms).
- **De-identification** through `@yggdrasil/deid`, plus the risk flags.
- **Review screen:** per file, what was removed, the flags and the receipt. Flagged series need an explicit confirmation, or can be excluded.

## Out of scope

- Viewers (WP-23, WP-24).
- Thumbnails (Phase 2, `docs/architecture.md` §15 deviation 8).

## Acceptance

- E2E: drop a synthetic multi-sequence MRI study → grouped, assigned, reviewed, uploaded; the rows decrypt to valid `entity-meta-v1`.
- A missing required series shows a warning and leaves the completion flag unset.
- A flagged series cannot be uploaded without confirmation.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
