# WP-17 · De-identification I: DICOM (PS3.15 Annex E)

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1; may run as soon as WP-01 is done)*
- **Depends on:** WP-01
- **Spec:** §7 (metadata de-identification, the TypeScript-core decision, server limits)

## Goal

`packages/deid` (`@yggdrasil/deid`): DICOM de-identification that follows the Basic Application Confidentiality Profile and the options chosen at project creation. It runs unchanged in a Web Worker and in Deno.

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
  - Retain Longitudinal Temporal Information with Modified Dates, using a per-patient date shift that is stored encrypted with the patient;
  - Retain Patient Characteristics;
  - Clean Descriptors;
  - the others from the profile, as the manifest selects them.
- **UID remapping:** `2.25.` + the decimal value of the first 128 bits of HMAC-SHA256(project UID secret, original UID). Re-uploads therefore map to the same new UIDs.
- **BurnedInAnnotation** is reported as a risk flag.
- **Receipts:** profile ID and version, options, and tool version.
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

## Acceptance

- The conformance and property tests are green, and `make gen` is drift-free.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
