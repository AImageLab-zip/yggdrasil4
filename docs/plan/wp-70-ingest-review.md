# WP-70 · Ingest review and grouping

- **Status:** done-with-followups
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

**What exists**

- **Rejection reasons** (`apps/web/src/pages/Upload.tsx`, `rejections()`): the scan's left-out files are one list (`data-guide="upload-rejected"`), an entry per reason (`data-guide="upload-rejected-reason"`, `data-reason` = `format`, `not-part10`, `modality`, `too-large`, `unreadable`, `duplicate`, `partner`, `bzip2`) with the reason in words and the first five names. Ingest codes map to reasons through `REASONS` (unknown codes read as unreadable; `no-entry` reads as format). New `RejectCode`s in `@yggdrasil/ingest`: `not-part10` (a file named `.dcm`/`.dicom`/`.dic` that is not DICOM: the DICOM accept rule now also takes such names so the worker can say why) and `too-large` (over `MAX_FILE_BYTES`, 2 GiB). `IngestHost.route` (`upload/ingest.ts`) puts DICOM files whose Modality no manifest plugin takes into `rejected` with `modality` instead of `unrecognized`. The `upload-unrecognized` and `upload-rejected-bzip2` anchors are gone (no tour used them).
- **Pseudonyms** (`@yggdrasil/deid` `dicomPseudonym`, `src/pseudonym.ts`, also used by `checkedPseudonym`): 1–64 characters, no `\`, `^`, `=`, control characters or edge spaces. `planProblems(…, dicom)` adds `pseudonym-dicom` for patients with DICOM series, and for every patient when `takesDicom(manifest.modalities, registry)` (an entry whose plugin reads DICOM, whose formats allow it and whose profile is `ps3.15-basic`). The patient card shows it while typing (other problems still wait for a first Review attempt).
- **Review** (`packages/ingest/src/pipeline.ts`): DICOM reviews list `P PatientName` and `P PatientID` first (new `AssetChange` action `P`, "Replaced by the pseudonym", in `@yggdrasil/plugin-api`) and drop the profile's top-level changes of those two tags.
- **Grouping** (`apps/web/src/upload/grouping.ts`): `canMerge`, `mergeSeries`, `mergeInStudy`, `splitChoices`, `splitSeries`, `splitInStudy` (`SplitBy`: file or attribute), `regroup` (used by `planFromScan`). `PlanSeries.regrouped` marks results. UI in `StudyAssignment.tsx` (`Regroup`): per series row a Merge menu (`data-guide="upload-series-merge"`, items `upload-merge-target`) listing compatible series of the study, and a Split menu (`upload-series-split`, items `upload-split-choice`: "One series per file", "By <attribute>"). `ScannedSeries.attributes` (optional, additive in `@yggdrasil/plugin-api`): per-asset values of the split attributes (`SPLIT_ATTRIBUTES` in `packages/ingest/src/dicom.ts`), all listed, offered when they differ.
- **Preamble-less DICOM** (`packages/ingest/src/bare.ts`): `dicomLayout(head, size)` (`part10`, `meta`, `bare` explicit/implicit little endian), `wrapPart10(file)`; `dicomModality(head, size)` reads every layout; the pipeline wraps before parsing (`readDicom`). Seed helper `withoutPreamble(file, "meta" | "bare")` in `scripts/seed/synthetic.ts`.
- **Timepoints** (`plan.ts` `withTimepoints`, `PlanStudy.timepointEdited`): every plan change on the upload page goes through it (`setPatients` wraps `setPlanPatients`); a study whose timepoint the uploader picked keeps it.
- `docs/architecture.md` §3: built-in ingest (preamble-less, new codes, split attributes), new "Upload grouping" item, upload review (P, reasons).

**Verification** (this session)

- `make check`: green (ingest 36 tests, web 434 + messages check, deid incl. `pseudonym.test.ts`, pytest 1305 passed / 7 skipped, lint, typecheck).
- Vitest: `packages/ingest/tests/bare.test.ts` (layouts, refusal of look-alikes and out-of-order tags, Modality and accept rules for every layout, wrapping meta-first, bare explicit and bare implicit files, a mixed series scanned as one and prepared as Part 10 with the pseudonym, `not-part10` and `too-large`), `pipeline.test.ts` (P changes, split attributes of a two-echo series), `packages/deid/tests/pseudonym.test.ts`, `apps/web/src/upload/grouping.test.ts` (merge rules and result, split by attribute and by file, rescans), `plan.test.ts` (`pseudonym-dicom`, `takesDicom`, `withTimepoints`).
- E2E (`CI=1 playwright test e2e/ingest.spec.ts e2e/upload.spec.ts --retries 0`): 6 passed. New in `ingest.spec.ts`: (1) rejected files grouped by reason (notes.txt format, junk.dcm not Part 10, a DX file modality, a copied instance duplicate); `Doe^Jane` refused as typed and Review stays in edit; a two-echo series split by EchoNumbers and two T1 halves merged, uploaded as series of 2, 2 and 4 assets; the review lists "Replaced by the pseudonym (2 fields): PatientName, PatientID"; then "Upload more" with a new study of the same patient: Baseline before the pseudonym, Follow-up once it names the existing patient. (2) A six-slice MR series, two slices meta-first and two bare, uploads; every stored instance is Part 10 with the pseudonym, and the series opens as a volume.
- `CI=1 make e2e`: 139 passed, 3 skipped (opt-in).
- `vite build`: dcmjs stays out of the main chunk (only the two ingest workers and the Cornerstone engine chunk hold it).

**Decisions and deviations**

- **Merged DICOM series keep their instances' own (remapped) Series Instance UIDs**; the platform series is what the uploader grouped. Split parts share the source series' UID.
- **Split attributes are all listed** (not only differing ones), so a merge can be split again by SeriesNumber or SeriesDescription.
- **Sizes of split parts** are estimated in proportion to their assets (`ScannedSeries.bytes` is per series); they serve progress only.
- **`P` is a new review action** rather than a host-side relabelling of DICOM keywords, so plugins say what their pseudonym replaces.
- **Big-endian bare data sets** are not recognized (retired transfer syntax); a bare file must start with group 0008 (or its meta) and show at least two ascending elements.
- **Too large** is the 2 GiB the de-identification can hold in one buffer, checked on the file size at scan.

**Follow-ups**

- WP-71 (ingest cost and resume) inherits the whole-file reads; the scan reads a wrapped DICOM file twice (head, then whole).
- Merging across studies or patients is not offered (the WP's scope); the uploader can still change a study's timepoint.
- The upload tour (WP-77) could point at the merge and split menus.

**Gotchas**

- The plan's `setPatients` on the upload page is a wrapper that recomputes default timepoints; use `setPlanPatients` only to replace the plan wholesale (reset).
- A merged series' key is `<a>+<b>` and split parts' `<key>/#n` or `<key>/<Attribute>=<value>`; run state (`UploadRun`) is keyed by plan keys, so regroup only before the upload starts (the menus are on the edit screen only).
