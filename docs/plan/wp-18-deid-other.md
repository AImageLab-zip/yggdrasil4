# WP-18 · De-identification II: other formats, receipts, risk flags

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-17
- **Spec:** §7 (NIfTI/NRRD, photos, filenames, pixel risk checks, receipts)

## Goal

Lossless metadata removal for the non-DICOM MVP formats, one receipt format for all formats, and the data behind the pixel-risk warnings.

## Scope

- **NIfTI-1/2:** clear `descrip`, `aux_file`, `db_name` and the other free-text fields, and drop all extensions.
- **NRRD:** clear key/value and comment fields, keeping only the geometry and encoding fields.
- **JPEG:**
  - drop the APPn segments other than JFIF (APP0) and ICC (APP2), and drop COM segments;
  - read the EXIF orientation first and return it as metadata, so viewers can apply it.
- **PNG:** drop the `tEXt`, `zTXt`, `iTXt`, `eXIf` and `tIME` chunks.
- **Filenames:** replaced by random IDs, and original names are never kept.
- **Risk flags:**
  - modalities known for burned-in text (US, SC, OT, secondary captures);
  - BurnedInAnnotation = YES;
  - photos always get a "check the pixels" flag.
- **A unified receipt type** shared with WP-17.

## Out of scope

HEIC, OCR (tesseract.js) and the mask tool, all deferred to Phase 2 and listed in `later-phases.md`.

## Acceptance

- Fixtures with planted identifiers come out clean.
- Byte-level tests prove the pixel data is untouched.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
