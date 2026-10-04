# WP-18 · De-identification II: other formats and risk flags

- **Status:** done-with-followups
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

**What exists** (all in `packages/deid/src`, exported from `@yggdrasil/deid`; no DOM APIs, so it runs in a worker and in Deno)

- `nifti.ts`: `deidentifyNifti(bytes)` (async). Single-file NIfTI-1 and NIfTI-2 in either byte order: empties `data_type`, `db_name`, `descrip`, `aux_file`, `intent_name` (NIfTI-1) or `descrip`, `aux_file`, `intent_name`, `unused_str` (NIfTI-2); drops the extensions (`vox_offset` becomes 352 or 544) and bytes after the voxels; keeps everything else. `.nii.gz` comes back gzipped. Two-file `.hdr/.img` pairs are refused.
- `nrrd.ts`: `deidentifyNrrd(bytes, dataFile?)` (async) and `nrrdDataFile(header)`. Keeps the geometry and encoding fields (`KEPT`, matched case- and space-insensitively), drops comments, key/value pairs and the rest (`content`, `labels`, `sample units`, `number`, unknown fields). Output is always one attached NRRD. Raw data is cut to exactly the voxels (line skip, byte skip including -1, trailing bytes); other encodings must not skip; gzip is recompressed; ASCII, hex and bzip2 data are copied. `LIST` and `%d` data files are refused.
- `jpeg.ts`: `deidentifyJpeg(bytes)` (sync). Keeps JFIF APP0 (thumbnail removed), ICC APP2 and Adobe APP14; drops other APPn (EXIF, XMP, IPTC, MPF, JFXX…), COM and bytes after EOI; parses through every scan, so segments between progressive scans are handled. Returns `orientation` (EXIF 1–8) read before EXIF goes.
- `png.ts`: `deidentifyPng(bytes)` (sync). Keeps an allowlist (critical chunks, `tRNS cHRM gAMA iCCP sBIT sRGB cICP mDCV cLLI bKGD hIST pHYs` and the APNG chunks); drops `tEXt zTXt iTXt eXIf tIME sPLT`, unknown ancillary chunks and bytes after IEND; refuses unknown critical chunks. Returns the `eXIf` orientation too.
- `orientation.ts`: `exifOrientation(tiff)`; `bytes.ts`: gzip through `CompressionStream`/`DecompressionStream` (no Blob), concat helpers.
- `file.ts`: `FieldChange { field, action: "X" | "Z" }` (the format's name for what was removed, never its value), `FileDeidResult { bytes, riskFlags, changes }`, `ImageDeidResult` (+ `orientation`), and `randomFileName(original)` (random UUID plus a known extension; `.nhdr` becomes `.nrrd`).
- `receipt.ts`: `fileReceipt(profile, riskFlags)` and `FILE_PROFILES` (`ps3.15-basic`, `strip-metadata`): profile and `PROFILE_VERSION`, `options: []`, tool, no `standard`.
- `dicom.ts`: risk flags from Modality (US → `ultrasound`; SC, OT → `secondary-capture`; XC → `photo`) and SOP Class (US, US multi-frame, enhanced US volume; SC and the four multi-frame SC classes; VL Photographic and Video Photographic), next to the two attribute flags; the list is sorted.
- `errors.ts`: new code `format` (invalid or unsupported input).
- Tests (87 in the package, 22 new): `nifti`, `nrrd`, `jpeg`, `png` plant `Doe^John 1970-01-01 MRN-0042` in every metadata place (text fields, extensions, comments, key/values, EXIF, XMP, IPTC, MPF, COM, text chunks, gzip file names, data file names, skipped and trailing bytes), assert none of it survives, and compare the output byte for byte with the expected kept parts (voxels, tables, frame, scans, IHDR/IDAT). Clean seed files (`niftiVolume`, `photoPng`) come back byte-identical. `dicom.test.ts` covers the modality flags, `receipt.test.ts` `fileReceipt` and `randomFileName`, `catalog.test.ts` that descriptors offer only implemented profiles. `tests/files.ts` holds the fixture helpers.
- Docs: `docs/architecture.md` §3 (other formats, their receipts, the risk flags); `specs/README.md` Unreleased note.

**Verification:** `make check` green; `deno check src/index.ts` passes (Deno 2.x from `~/.deno/bin`), and a Deno run of `deidentifyNifti` (gz), `deidentifyNrrd` and `deidentifyPng` on seed data worked.

**Decisions and deviations**

- **No receipt schema change.** Non-DICOM receipts omit `standard`, list no options (the manifest's options are DICOM options and none applies), and do not name the format: the receipt is plaintext and the asset's MIME type is encrypted (spec §4), so a `format` field would add server-readable metadata.
- **Adobe APP14 is kept**, beyond the WP's JFIF/ICC list: its colour-transform flag changes how CMYK/YCCK JPEGs decode, and it holds no free text.
- **Allowlists, not blocklists**, for NRRD fields and PNG chunks: the WP's PNG list (`tEXt zTXt iTXt eXIf tIME`) is a subset of what goes. Unknown ancillary data can carry anything.
- Trailing bytes (after NIfTI voxels, NRRD raw data, JPEG EOI, PNG IEND) and NRRD skipped bytes are dropped: they are not image data and can hold another format's header.
- The photo flag is `photo` and applies to every JPEG and PNG (the format cannot tell a photo from an exported X-ray), and to DICOM XC and VL photographic images.
- `PROFILE_VERSION` (1) covers all profiles and formats; bump it when any output changes.

**Follow-ups**

- **WP-21:** dispatch by format: DICOM → `deidentifyPart10` + `dicomReceipt`; NIfTI → `deidentifyNifti`; NRRD → for a `.nhdr`, find the file `nrrdDataFile(header)` names (relative to the header's folder), pass both, and upload one asset; JPEG/PNG → `deidentifyJpeg`/`deidentifyPng`. Non-DICOM series get `fileReceipt(entry.deid.profile, union of riskFlags)`. Name assets with `randomFileName` if a name is kept at all. Store the image `orientation` with the encrypted asset or series metadata (WP-19's entity meta) so viewers apply it. The nifti/nrrd functions are async (streams), the image ones sync; run all of them in the worker.
- **WP-21/WP-16b:** manifest rules allow an image2d entry with profile `strip-metadata` and format `dicom`; `deidentifyPart10` refuses that profile. Either the wizard pairs `strip-metadata` with PNG/JPEG only, or the upload refuses DICOM in such entries.
- **WP-22:** show `changes` (DICOM `DeidChange`, others `FieldChange`) and map the risk flags `ultrasound`, `secondary-capture`, `photo` to messages.
- **Phase 2** (unchanged): HEIC, OCR, the mask tool; NIfTI two-file pairs and multi-file NRRD data if users need them.

**Gotchas**

- Vitest's `toEqual` treats any two `ArrayBuffer`s as equal; the tests compare bytes with `Buffer.equals` (`same` in `tests/files.ts`).
- `CompressionStream` output is not byte-stable across runtimes, so gzipped outputs are compared after gunzip; uncompressed outputs are byte-exact.
- TypeScript 7's DOM types want `Uint8Array<ArrayBuffer>` for stream chunks; `bytes.ts` copies views of shared memory instead of casting.
