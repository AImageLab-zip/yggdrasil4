# WP-70 · Ingest review and grouping

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: ingest and de-identification)
- **Depends on:** WP-41; after WP-54g (the last export WP)
- **Spec:** §7 (upload steps 1–5); `docs/architecture.md` §3 (Ingest seam, Built-in ingest, Upload review)

## Goal

Uploaders can see why files were rejected, fix the grouping before upload, and are stopped early when a pseudonym cannot be written; the review screen describes what really happens.

## Inputs from earlier WPs

- WP-22:
  - rejected files are listed without their reason codes;
  - pseudonyms longer than 64 characters, or containing `\`, `^` or `=`, fail when written to DICOM; `planProblems` should refuse them earlier;
  - the review lists PatientName and PatientID as emptied although the pseudonym is written over them (cosmetic);
  - there is no UI to merge or split series; non-DICOM files become one series per file, grouped by folder; DICOM without the Part 10 preamble is refused; timepoint defaults ignore a patient's earlier studies.
- WP-41: DICOM de-identification changes (sequences, unlisted attributes) that the review lists.
- WP-52: the upload page's form text autosaves like the rest of the app.

## Scope

- Rejected files grouped by reason with the reason in words (unsupported format, not Part 10, modality not in the manifest, too large, unreadable).
- Pseudonym validation in `planProblems` with the DICOM limits, shown on the patient card.
- The review lists PatientName and PatientID as "replaced by the pseudonym".
- Merge two series (same patient and study, compatible entry) and split a series by a chosen attribute or by file, before upload.
- Accept DICOM without the 128-byte preamble when the data set starts with a valid group 0008 or 0002 element (wrapping it as Part 10 after de-identification).
- Timepoint defaults continue after the patient's existing studies (read from the index).

## Out of scope

Ingest performance and resume (WP-71).

## Acceptance

- Vitest for the pseudonym rules, the merge and split operations and the preamble-less reader.
- E2E (`ingest.spec.ts`, `upload.spec.ts`): rejected files show reasons; an invalid pseudonym is refused before upload; merging and splitting change what is uploaded; a preamble-less DICOM uploads and opens; a patient with a study at timepoint 1 gets timepoint 2 by default for a new study.
- `make check` and `make e2e` are green.

## Handoff notes

*Written by the session that executes this WP.*
