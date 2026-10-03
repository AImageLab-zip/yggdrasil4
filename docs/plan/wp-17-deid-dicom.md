# WP-17 · De-identification I: DICOM (PS3.15 Annex E)

- **Status:** todo
- **Phase:** 1 — MVP *(may run any time; it only needs WP-01)*
- **Depends on:** WP-01
- **Spec:** §4 (series de-identification receipt), §7 (metadata de-identification, the TypeScript-core decision, server limits)

## Goal

`packages/deid` (`@yggdrasil/deid`): DICOM de-identification that follows the Basic Application Confidentiality Profile and the options chosen at project creation. It runs unchanged in a Web Worker and in Deno.

## Inputs from earlier WPs

- Profile and option IDs used by the templates and descriptors: `ps3.15-basic`, `retain-long-modified-dates`, `retain-patient-chars`, `clean-descriptors` (WP-01; WP-13 owns the catalog labels).
- Series rows store `deid_receipt` as plaintext JSONB of at most 16 KiB; its format was left to this WP (WP-11). Spec §4 lists it as "profile, options, tool versions".
- The UID mapping key is the project secret `deid-uid` (`GET/PUT …/secrets/{name}`, a `project-secret` small object; the seed creates one) (WP-11).
- `scripts/seed/synthetic.ts` writes DICOM Part 10 files (`ctSeries`), usable as test input (WP-11, WP-12).

## Scope

- **Rule generator:**
  - a script downloads a **pinned** edition of the standard's `part15.xml`, recording its URL, edition and SHA-256;
  - it generates `rules.generated.ts`: tag and keyword → action code, plus the option columns.
  - The generated file is committed and covered by `make gen`.
- **Engine** over dcmjs datasets:
  - action codes D, Z, X, K, C, U and their composite forms;
  - recursion into sequences;
  - all private tags removed.
- **Options:**
  - Retain Longitudinal Temporal Information with Modified Dates, using a per-patient date shift returned to the caller (WP-21 stores it encrypted with the patient);
  - Retain Patient Characteristics;
  - Clean Descriptors;
  - the others from the profile, as the manifest selects them.
- **UID remapping:** `2.25.` + the decimal value of the first 128 bits of HMAC-SHA256(project UID secret, original UID). Re-uploads therefore map to the same new UIDs.
- **BurnedInAnnotation** is reported as a risk flag.
- **Receipt contract:** a new schema `specs/deid/receipt-v1` (profile ID and version, options, tool name and version, standard edition, risk flags), shared with WP-18. It is an addition to specs v1 (a minor release, `specs/README.md` changelog). The API validates `deidReceipt` against it on series create and update.
- **Conformance suite:**
  - a synthetic dataset populates every Annex E attribute, and the test asserts the expected action per tag;
  - deterministic UID mapping across runs;
  - a property test: no listed attribute keeps its original value unless an enabled option retains it.

## Out of scope

- NIfTI, NRRD and image formats (WP-18).
- The upload UI (WP-21, WP-22).
- OCR and the pixel mask tool (Phase 2).

## Design notes

- dcmjs is used to parse only; its built-in anonymizer is not used (spec §7).
- No DOM APIs, so the same code runs in a worker and in Deno (for the future CLI).
- The date shift is identifying-adjacent: it turns shifted dates back into real ones. Return it separately from the dataset so WP-19 and WP-21 can decide where it is stored.

## Acceptance

- The conformance and property tests are green, and `make gen` is drift-free.
- Receipt fixtures pass in both fixture suites; the API refuses an invalid receipt.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
