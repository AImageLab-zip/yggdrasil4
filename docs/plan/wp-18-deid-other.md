# WP-18 · De-identification II: other formats and risk flags

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-17
- **Spec:** §7 (NIfTI/NRRD, photos, filenames, pixel risk checks, receipts)

## Goal

Lossless metadata removal for the non-DICOM MVP formats, receipts for every format, and the data behind the pixel-risk warnings.

## Inputs from earlier WPs

- WP-17: `@yggdrasil/deid`, the `specs/deid/receipt-v1` schema and the BurnedInAnnotation flag.
- Profile `strip-metadata` is the templates' ID for non-DICOM formats (WP-01).
- `scripts/seed/synthetic.ts` writes NIfTI-1 volumes and orientation phantoms (sform and qform) and PNGs (WP-11, WP-12).

## Scope

- **NIfTI-1/2:** clear `descrip`, `aux_file`, `db_name` and the other free-text fields, and drop all extensions. Gzipped input stays gzipped.
- **NRRD:** clear key/value and comment fields, keeping only the geometry and encoding fields. A detached header (`.nhdr`) and its data file become one attached NRRD.
- **JPEG:**
  - drop the APPn segments other than JFIF (APP0) and ICC (APP2), and drop COM segments;
  - read the EXIF orientation first and return it as metadata, so viewers can apply it.
- **PNG:** drop the `tEXt`, `zTXt`, `iTXt`, `eXIf` and `tIME` chunks.
- **Filenames:** replaced by random IDs, and original names are never kept.
- **Risk flags:**
  - modalities known for burned-in text (US, SC, OT, secondary captures);
  - BurnedInAnnotation = YES;
  - photos always get a "check the pixels" flag.
- **Receipts** for these formats in the WP-17 schema; a missing field is added as an optional one (a minor change).

## Out of scope

HEIC, OCR (tesseract.js) and the mask tool, all deferred to Phase 2 and listed in `later-phases.md`.

## Acceptance

- Fixtures with planted identifiers come out clean.
- Byte-level tests prove the pixel data is untouched.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
