# WP-68 · More file formats in the viewer and ingest

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: viewer and formats)
- **Depends on:** WP-42 (NRRD and parser limits); after WP-54g (the last export WP)
- **Spec:** §5, §7, §12; `docs/architecture.md` §3 (Other formats), §11

## Goal

The common NRRD and NIfTI variants and 16-bit PNGs are accepted and shown correctly, radiographs show orientation letters, and stacks in linked cells follow navigation.

## Inputs from earlier WPs

- WP-18, WP-24: NRRD `hex` and `bzip2` encodings and detached NRRD are refused by the viewer; NIfTI `.hdr/.img` pairs and multi-file NRRD are refused at ingest.
- WP-42: de-identification re-serializes NRRD payloads (hex decoded; bzip2 refused unless a vetted decoder exists).
- WP-23: radiographs get no orientation letters (Patient Orientation (0020,0020) is unused); 16-bit PNGs show at 8 bits.
- WP-24: in a linked hanging-protocol cell, a stack fallback does not follow linked navigation.

## Scope

- Ingest and view NIfTI `.hdr/.img` pairs (one asset after de-identification) and multi-file (detached, `data file:` list) NRRD; NRRD `hex` is converted to raw at de-identification; `bzip2` follows WP-42's decision (decoder or a clear refusal message).
- Orientation letters on 2D DICOM from Patient Orientation, and from the image orientation where present.
- 16-bit PNG decoded at full depth (WebCodecs or the WASM path), with window and level.
- Stack fallbacks in linked cells follow the linked position (nearest slice by position, or by index when there is no geometry).

## Out of scope

Decode-path testing and memory (WP-69).

## Acceptance

- Vitest and ingest tests with generated fixtures for each format (hdr/img pair, detached multi-file NRRD, NRRD hex, 16-bit PNG).
- E2E: upload and open each new format; a DX image shows orientation letters; a 16-bit PNG's window changes reveal values above 255; a linked stack cell follows navigation.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **NIfTI pairs** (`packages/deid/src/nifti.ts`, `deidentifyNiftiPair(hdr, img)`): a `ni1`/`ni2` header (either byte order, NIfTI-1 or -2; `.hdr.gz` inflated up to 16 MiB) and its voxels (at the `.img`'s own `vox_offset`; `.img.gz` bounded by the declared size) become one single file (`n+1`/`n+2`, `vox_offset` 352/544) cleaned as single files are; gzipped when the `.img` was. Changes list the text fields, `extensions`, `skipped data` and `trailing data`.
- **NRRD** (`packages/deid/src/nrrd.ts`): `deidentifyNrrd(header, data?)` takes one data file or a list; `nrrdDataFiles(header)` (replacing `nrrdDataFile`) lists them: one name, `LIST [subdim]` (names on the header's remaining lines), or `<pattern> <min> <max> <step> [subdim]` with one `%d`/`%0Nd`/`%Nd` (the pattern may hold spaces; at most 65536 files). Each file is a slab of the first `subdim` axes (default: everything for one file, all axes but the last for several); their count must match the sizes; line and byte skips apply per file. Hex data is written as raw bytes (`encoding: raw`). `nrrdEncoding(header)` names the encoding; bzip2 stays refused (WP-42's decision; no vetted decoder).
- **Ingest** (`packages/ingest`): `niftiKind` in `accept.ts` (`single`, `header` by magic or `.hdr.gz`, `image` by `.img`/`.img.gz`); the pipeline pairs a header with the image of the same folder and stem, and a detached NRRD header with every data file it names. New reject codes `nifti-pair` (a half of a pair) and `nrrd-bzip2` (the header and its data file); the upload page shows the bzip2 reason (`upload.rejectedBzip2`, `data-guide="upload-rejected-bzip2"`) apart from "could not be read". Patient Orientation (0020,0020) is recorded as `patientOrientation` in the DICOM asset structure.
- **Contracts**: `data/entity-meta-v1` gains `patientOrientation` (two strings of 1–3 letters A P R L H F), fixtures `valid/asset-dicom-radiograph.json`, `invalid/asset-patient-orientation-text.json`; `specs/README.md` Unreleased note.
- **Viewer** (`packages/cornerstone`):
  - `png16.ts`: `decodePng16` / `isPng16`. 16-bit PNGs (colour types 0, 2, 4, 6; filters; Adam7) decoded from memory with `DecompressionStream("deflate")`, bounded by IHDR's size; grey (or all-grey colour) images keep 16 bits (`Uint16Array`; the loader's picture metadata say bits 16 and `dataType: "Uint16Array"`), colour ones the high byte. `decode.ts` routes them there before `ImageDecoder`.
  - `volumeFile.ts` reads NRRD `hex` too (uploads de-identified before WP-68 kept hex), and so does the SDK (`_nrrd_voxels` in `sdk/python-processor/src/yggdrasil_processor/volumes.py`).
  - `stack.ts`: `patientOrientationEdges` (letters from Patient Orientation, following the camera), `stackPlanes`, `nearestImage`, `stackFraction`, `imageAtFraction`. `StackViewer` draws Image Orientation letters where present, else Patient Orientation letters, and joins the cell's `NavigationLink`: it follows to the nearest image (positions) or by index (none), publishes its image's centre (or null) and its fraction, without echoing.
  - `@yggdrasil/viewer-shell`: `NavigationLink` carries `(point | null, fraction?)` (`LinkFollower`); `VolumeViewer` publishes its slice fraction and ignores null points.
  - Test hooks: `setVoi(lower, upper)` on stack viewers; `viewerHook(…).view()` and `.setVoi()` in `e2e/viewer.ts`.
- **Seed helpers** (`scripts/seed/synthetic.ts`): `ctSeries({ patientOrientation })` writes a projection image (no IPP/IOP/frame of reference, Patient Orientation set); `grey16Png({ interlaced })` and `GREY16_PNG` (halves of 1000 and 1100, every filter type).
- **Tests**: deid `nrrd.test.ts` (pattern, LIST with subdim and gzip, hex to raw, `nrrdEncoding`, refusals), `residual.test.ts` (hex now raw), `nifti.test.ts` (pairs: clean, planted, gzip, NIfTI-2 big-endian, refusals); `ingest/tests/pipeline.test.ts` (pairing, multi-file and hex NRRD, bzip2 and orphan refusals, DX Patient Orientation); `cornerstone/tests/formats.test.ts` (16-bit PNG plain and Adam7, letters, nearest image, fractions), `volume.test.ts` (NRRD hex phantom); `viewer-shell` link test (null point and fraction). E2E `apps/web/e2e/formats.spec.ts`: a folder upload of a `.hdr/.img` pair, an NRRD over 33 slice files (`%02d`), a hex NRRD (each opens as one volume with the phantom's markers in place and a 41×37×33 geometry), a DX radiograph (letters R/L/S/I from `L\F`), a 16-bit PNG (default window centre above 1000; a 1000–1100 window shows its halves black and white) and a T1/T1c/T2/FLAIR study whose FLAIR misses a slice (a stack cell that follows the volume cells to the nearest image and leads them).

**Verification** (run in this session)

- `make check`: green.
- `CI=1 pnpm --filter @yggdrasil/web exec playwright test e2e/formats.spec.ts --retries 0`: passed (with the seed setup).
- `CI=1 make e2e`: 135 passed, 3 skipped, 1 flaky (`projects.spec.ts` guides, passed on its retry; unrelated to this WP). Run before the `PROFILE_VERSION` bump and the SDK's hex reader, which `make check` covers.
- `uv run pytest sdk/python-processor/tests/test_bounds.py -k hex`: passed.

**Deviations and decisions**

- **bzip2** stays refused (no vetted decoder), now with a reason at scan time instead of a generic "could not be read".
- **Hex NRRD is converted to raw** at de-identification (the WP's scope), and the viewer also reads hex for uploads made before; `PROFILE_VERSION` is 4 (the NRRD output changed).
- **Patient Orientation is stored** in the encrypted asset metadata (a minor, additive contract change): the viewer needs it before or without parsing the instance, as for Image Orientation.
- **Linking by index** uses the place as a fraction of each viewer's length; volume viewers do not follow a null point (a stack without geometry linked to volumes), only stacks do.
- **16-bit colour PNGs** are shown at 8 bits (high byte), as the viewer shows colour; only grey keeps 16 bits.

**Follow-ups**

- A volume cell could follow a geometry-less stack by fraction (not done: volumes always have geometry, and a mixed protocol of pictures and volumes is not a case the built-in protocols make).
- Analyze 7.5 `.hdr` files (no NIfTI magic) are not accepted; NRRD data files are picked by the data-file extensions (`.raw`, `.raw.gz`, `.raw.bz2`, `.zraw`), so a `LIST` naming other extensions finds no data file (`nrrd-data`).

**Gotchas**

- The workspace worklist is virtualized: an E2E looking for a row outside the viewport should search the worklist (`Search pseudonyms`) instead of reading the DOM.
- A `data file: LIST` must be the header's last field: the names follow it to the header's end.
- Playwright's `setFiles(<directory>)` on the folder chooser keeps the folder structure, which is how non-DICOM files get their patients.
