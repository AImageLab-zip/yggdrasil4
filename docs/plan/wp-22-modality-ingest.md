# WP-22 · Modality ingest and review screen

- **Status:** done-with-followups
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

**What exists**

- **`@yggdrasil/ingest`** (`packages/ingest`), new: the built-in imaging ingest, used by both plugins.
  - `accept.ts` (`@yggdrasil/ingest/accept`, no DICOM library): `IngestConfig` (`formats`, `dicomModalities`), `acceptRules(config)`, `dicomModality(head)` (walks the Part 10 meta and the data set up to (0008,0060), explicit or implicit VR, little or big endian, skipping undefined-length sequences; `undefined` when the head cannot tell, for example deflated), and the format sniffers. NIfTI-1/2 by header size and magic, `.nii.gz` by gzip magic and name, NRRD by `NRRD000`, detached NRRD data files by name (`.raw`, `.raw.gz`, `.raw.bz2`, `.zraw`), PNG, JPEG.
  - `match.ts`: `matchSequence(label, sequences)` (longest sequence ID or name that starts a word of the label: "AX T1C POST" → T1c), `matchEntry(candidates, dicomModality)`, `candidateEntries(entries, format)` (format fits; DICOM only with `ps3.15-basic`), `deidOf(entry)` (default `ps3.15-basic`, no options).
  - `dicom.ts`: header reading for grouping (`fileInfo`), study fields (`studyOf`: shifted date, description), series metadata (`seriesOf`: description and a `header` summary of 22 acquisition attributes that survived de-identification), asset structure (`structureOf`).
  - `pipeline.ts`: `createIngest(config)`, an `IngestPipeline`. It groups DICOM by Patient ID (else name), Study and Series UID, one asset per instance ordered by Instance Number, and refuses duplicates by SOP Instance UID. Other formats are one series per file, with the folder standing for patient and study; a detached `.nhdr` and its data file form one asset. Reject codes: `format`, `unreadable`, `modality`, `duplicate`, `no-entry`, `nrrd-data`. `describe` de-identifies the first instance (DICOM) and builds `dicomReceipt` or `fileReceipt` from the scan's risk flags. `review` and `prepare` de-identify each asset (`deidentifyPart10`, `deidentifyNifti`, `deidentifyNrrd`, `deidentifyPng`/`Jpeg`). Asset meta: `dicom` structure, `image` size and orientation, and `application/gzip` for gzipped NIfTI.
- **Plugins:** `plugins/modality-{volume,image2d}/src/ingest.ts` (`VOLUME_INGEST`: CT, MR, PT; `IMAGE2D_INGEST`: CR, DX, MG, IO, PX; exported as `…/ingest`), `worker.ts` (`serveIngest(createIngest(…))`), with `accept` and `ingest` on the plugin.
- **`@yggdrasil/deid`:** `readPart10(file, header?)` (stops before the pixel data; `DeidError("format")`), `dicomRiskFlags(dict)`, `dicomStrings(element)`. `deidentifyPart10` now also returns the `dataset`. `ImageDeidResult` gains `width`/`height` (PNG IHDR, JPEG SOF).
- **`@yggdrasil/plugin-api` seam:** `open(files, paths)`; `ScannedSeries.entries` (the candidate entries) and `.riskFlags`; `review(series, context)` → `AssetReview[]` (`files`, `changes: {field, action: X|Z|D|C|U}`).
- **`@yggdrasil/ui`:** `droppedFiles` and `DropZone.onFiles` give `DroppedFile {file, path}` (path from the dropped folder).
- **`apps/web/src/upload/`:**
  - `plan.ts`: `PlanSeries` holds `modality`, `sequence`, `excluded` and `confirmed`; `PlanStudy` holds `timepoint`. Also `planSeries`, `included`, `hasSeries`, `unconfirmedSeries`, and `planFromScan(series, previous, timepoints)`, which keeps assignments across rescans and gives new studies the timepoints in order.
  - `structure.ts`: `missingSeries`, `completionFlags`, `REQUIRED_SERIES_FLAG = "required-series"`.
  - `StudyAssignment.tsx`: timepoint, entry and sequence selects, plus the missing-series warning.
  - `ReviewView.tsx`: the review screen.
  - `run.ts`: uses the assignment, skips excluded series, writes `timepoint`, and recomputes completion flags once a patient's series are all uploaded. Also `patientIdOf`, `RunDeps.structure` and `UploadRun.completion`.
  - `ingest.ts`: `UploadFile`, `IngestHost.review`.
  - `stub/`: `withStub(real)` puts the stub in front of real ingest in E2E builds.
- **Page flow:** edit (pseudonyms, forms, assignment) → **Review** (`upload-review`) → review phase (`upload-back`, `upload-start`) → running. New guide anchors: `upload-review`, `upload-back`, `upload-study`, `upload-timepoint`, `upload-series-modality`, `upload-series-sequence`, `upload-missing`, `upload-review-patient`, `upload-review-series` (`data-state`: `running|done|failed|unconfirmed|excluded`), `upload-review-flags`, `upload-review-confirm`, `upload-review-exclude`, `upload-review-summary`, `upload-review-files`, `upload-review-error`. The `upload-patient-series` anchor moved to each series row.
- **Seed helper:** `ctSeries` takes `modality` (CT, MR, DX), `description`, `patientId`, `studyUid`, `studyDate`, `burnedIn`.
- **Docs:** `docs/architecture.md` §3 (ingest seam, built-in ingest, upload review, completion flags).

**Verification**

- `make check` green: pytest 646; Vitest web 101, ingest 19, deid 91, ui 39, plugin-api 29, specs 300, modality plugins 2+2, …. `make gen`: no drift. `vite build` succeeds: dcmjs appears only in the two plugin worker chunks, and no `YGG-STUB` in `dist/`.
- Unit tests:
  - `packages/ingest/tests/` covers accept rules and Modality peeking (explicit and implicit VR, undefined-length sequences, deflated); sequence and entry matching; and the pipeline on synthetic files. That includes MR grouping across two patients, ordering, duplicates, a DX file refused, NIfTI by folder, NRRD pairing and an orphaned data file, and sequences. Describe is checked for the shifted date, the header summary and a valid receipt with flags; review and prepare for valid `entity-meta-v1`, the pseudonym in the output and deterministic bytes. PNG gets its photo flag and size, and an entry without a fit is refused.
  - Plan: timepoints, assignments kept, unconfirmed and excluded series.
  - Structure: required series per timepoint and completion flags.
  - Stub: `withStub` routing.
  - deid: `readPart10` header mode, image sizes.
- **E2E** (`CI=1 playwright test e2e/ingest.spec.ts e2e/upload.spec.ts --retries 0`: 3/3 with the seed setup). Steps of `e2e/ingest.spec.ts`:
  - It drops 14 synthetic DICOM files: two patients, one MR study each, T1, T1c, T2 and a burned-in FLAIR for the first; the second has no FLAIR.
  - Grouping: "7 series of 2 patients", each series assigned to `Brain MRI` with the right sequence and Baseline.
  - The second patient shows "Missing required series: Brain MRI FLAIR."
  - Review: 7 series, FLAIR `unconfirmed` with the burned-in message, summary and per-file details.
  - Upload is refused until FLAIR is confirmed, then completes.
  - No request carries `MRN-7`, `Doe`, a pseudonym or "FLAIR".
  - Server: patients' completion `{"required-series": true}` and `{}`; studies at `baseline` with dates shifted; 7 series rows `mri`/`ygg.volume@1` with sequences `flair,t1×2,t1c×2,t2×2` and valid receipts (FLAIR flagged); 14 assets with `dicom` meta and remapped UIDs; every row valid `entity-meta-v1`.
  - A downloaded instance decrypts to DICOM whose Patient ID is the pseudonym.
  - `upload.spec.ts` now passes through the review step (stub series), and its studies carry `baseline`. axe passes in the edit and review states.
- The full `make e2e` suite was not rerun; only the two upload specs and the seed setup ran.

**Decisions and deviations**

- **Review after pseudonyms.** Spec §7 lists the review (step 5) before pseudonyms (step 6). De-identification writes the pseudonym and the patient's date shift (WP-21's two-phase seam), so the review runs `review` with the real context, and its output is what will be uploaded. The page assigns new patients' row IDs at review time (`patientIdOf`), so review and upload use the same date shift.
- **Risk flags are read at scan time,** from the raw header (`dicomRiskFlags`) or the format (photos). The receipt's flags therefore come from the scan, and the edit screen already badges flagged series.
- **One shared package** for both plugins' ingest, rather than code in each plugin: DICOM handling is the same, and only modalities and formats differ.
- **Completion flags** have one key, `required-series`: either true or absent, never false. It is written by the uploading client after the patient's series complete, from the index plus the new studies.
- **The stub is no longer a replacement:** E2E builds put it in front of the real pipeline, so the transfer test keeps its stub files and the ingest test uses real DICOM.
- The DICOM accept rule gives files whose Modality it cannot read in the head to the first plugin; that plugin's scan checks the parsed Modality (`modality` reject).

**Follow-ups**

- **WP-23/WP-24:** `SeriesMeta.geometry` (canonical volume geometry) is not computed; viewers sort instances by the asset `dicom` structure. The `header` summary is there.
- **Pseudonyms and DICOM:** a pseudonym longer than 64 characters or containing `\`, `^` or `=` cannot be written as a DICOM name or ID. The review shows the series as failed (it must be left out). `planProblems` could refuse such pseudonyms earlier, for projects with DICOM entries.
- **Grouping limits:** no UI to merge or split series. Non-DICOM files are one series per file, grouped into patients only by folder. DICOM without the Part 10 preamble is not accepted. Timepoint defaults ignore an existing patient's earlier studies, because the pseudonym is typed after scanning.
- **Cost:** scanning reads each DICOM file whole (it parses only the header). Each file is de-identified once for the review and again to upload (plus the first instance in `describe`), and there is no scan progress callback. Fine for MVP sizes; revisit for large CTs.
- The review lists DICOM changes as Annex E records them: PatientName and PatientID appear as emptied or replaced, even though the pseudonym is written over them afterwards.
- Rejected files are listed without their reason codes (`RejectCode`); show the reasons if users need them.
- Still open from WP-21: matching re-uploaded series by remapped UIDs.

**Gotchas**

- dcmjs's `readFile` with `untilTag` leaves a placeholder element at that tag; `readPart10` deletes it.
- The plugins' `index.ts` must import only `@yggdrasil/ingest/accept` and `./ingest.ts`, so dcmjs stays in the worker chunks; the workers import `@yggdrasil/ingest`.
- The stub worker picks the real config from `self.name` (`ygg-stub ygg.image2d` or `ygg-stub ygg.volume`).
- FormatJS IDs must be lowercase camelCase segments (`upload.review.action.removed`, not `…action.X`).
