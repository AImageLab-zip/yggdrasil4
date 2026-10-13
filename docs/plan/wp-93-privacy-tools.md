# WP-93 · Pixel privacy tools

- **Status:** done-with-followups
- **Phase:** 2 (item 12, [later-phases.md](later-phases.md))
- **Depends on:** WP-79
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 12 and the owner's decisions there first)

## Goal

Uploads can find and hide identifying pixels.

## Scope

- OCR (tesseract.js) highlighting of burned-in text before upload; a rectangle mask tool applied across a series before encryption.
- The head CT/MRI defacing processor's descriptor in `processors/defacing/` with a README for its future implementation; derived (defaced) series as processor outputs if the platform needs a new output type.
- **Processing algorithms are not implemented here** (owner, 11 October 2026): the WP adds the platform support, the processor's descriptor (manifest entry) in `processors/`, and documentation for a future session that implements and activates it on a GPU machine. Tests use a trivial CPU test processor, not the real algorithm.
- HEIC photos at ingest.

## Out of scope

Automatic face detection in photos.

## Acceptance

- E2E: a synthetic image with burned-in text is highlighted and masked before upload; the uploaded pixels are masked.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**Status: done-with-followups** (13 October 2026, one session). Uploads can find burned-in text, mask it in every image of a series before encryption, and take HEIC photos; the defacing processor is a descriptor and README. `docs/architecture.md` §30 is the design record (deviation 16); contracts **1.19.0**.

### What exists now

- **Contracts 1.19.0** (additive): `data/entity-meta-v1` series `pixelMasks` (1–64 `PixelMask` `{x, y, width, height}`), the record of what was masked; fixtures `valid/series-masked.json`, `invalid/series-mask-empty.json`, `invalid/series-masks-none.json`. `ygg.image2d` descriptor 1.1.0: format `heic`. `specs/templates/dermatology-photo.json` takes `heic`.
- **`@yggdrasil/deid`:** `mask.ts` (`maskDicom` for native DICOM: MONOCHROME1/2, RGB, YBR_FULL, 8/16 bits, signed, planar, multi-frame; `maskPng`: 8/16-bit non-interlaced, non-animated, refiltered and re-deflated; `checkedMasks`, `MAX_MASKS` 64, `dicomMaskProblem`, `pngMaskProblem`); `deidentifyPart10(file, settings, masks)`; `heic.ts` `deidentifyHeic` (in place: Exif/XMP items, item names, `udes`, unknown boxes to `free`; image sequences and non-HEIC HEIF refused); `heic-decode.ts` (export `./heic-decode`, `decodeHeic` via libheif-js 1.23.2's inlined-WASM bundle, types in `libheif.d.ts`); `DeidError` code `mask`; pako `deflate` typed. Fixture `tests/heic/photo.heic` (ImageMagick + libheif, EXIF and XMP planted). Tests `heic.test.ts`, `mask.test.ts`.
- **`@yggdrasil/plugin-api`:** `IngestPipeline.preview(series, index)` → `PixelPreview` (`width`, `height`, `rgba`, `maskProblem` `compressed` | `layout`), `ScannedSeries.pixels`, `IngestContext.masks`, `PixelMask`.
- **`@yggdrasil/ingest`:** `preview.ts` (DICOM native windowed / JPEG Baseline frames, PNG and JPEG via `ImageDecoder`, HEIC via libheif; `NoPreview` code `no-preview`); pipeline: `heic` format (`image/heic`, flagged `photo`), masks applied in `prepare` (DICOM native, PNG), refused for every other format, slides and waveforms; `accept.ts` `isHeic` and `isMp4` no longer taking HEIF/AVIF `ftyp` boxes.
- **Web:** `upload/pixels.ts` (TSV words, line masks, clipping, grey PGM for OCR), `upload/ocr.worker.ts` + `ocr.ts` (`findText`, `stopOcr`; tesseract.js-core 6.1.2 SIMD-LSTM WASM and `@tesseract.js-data/eng` best-int model served as app assets; types `tesseract.d.ts`), `upload/PixelTools.tsx` (disclosure "Check pixels: find text and mask it" in each review card of a `pixels` series: image stepper, canvas picture with SVG overlay, drag to draw, **Find text**, **Mask the text found**, **Add a mask**, numeric mask fields, remove; the mask problem said for compressed pixels), `ReviewView` `pixels` prop (`PixelServices`), `pages/Upload.tsx` wiring (OCR stopped on unmount, reset and lock), `PlanSeries.masks` (kept with the resumable plan), `run.ts` passes masks in the context and writes `pixelMasks`; HEIC in `StackViewer`/`decode.ts`; error message for `mask`. Anchors: `upload-review-pixels` (`data-masks`), `pixels-picture`, `pixels-overlay`, `pixels-text-box`, `pixels-mask-rect`, `pixels-image`, `pixels-find`, `pixels-ocr` (`data-state`, `data-count`), `pixels-mask-text`, `pixels-add`, `pixels-masks`, `pixels-mask`, `pixels-mask-remove`, `pixels-mask-problem` (`data-problem`), `pixels-no-preview`. Guide step `upload-review-pixels` (`guide.upload.pixels`). Vite: `libheif-js` excluded from and `tesseract.js-core` included in pre-bundling.
- **SDK:** input suffix `.heic`.
- **Processor:** `processors/defacing/descriptor.json` (labelmap output `face`, parameters `ears`, `margin`, triggers manual and on-upload) and `README.md`; `test_sessions.py::test_the_published_descriptors_are_valid` now covers every published descriptor.
- **E2E** `apps/web/e2e/privacy.spec.ts` (the acceptance); `fresh.ts` `seriesList()`; `scripts/seed/synthetic.ts` `burnedInDicom`, `BURNED_IN`, `textPixel`, `burnedInValue` (a 5 × 7 font OCR reads).
- **Docs:** architecture §14 note, deviation 16, §30; specs changelog; later-phases item 12; landing `privacy-security.md`.

### Verification

- `make check`: green (pytest 1807 passed, 8 skipped; web Vitest 587 passed, 1 skipped; every package's tests, lint, typecheck). `make gen` regenerated the validators and types.
- `e2e/privacy.spec.ts`: passed. A two-instance ultrasound series with "ROSSI MARIA 14/03/2026" burned into a 48-row band: the review previews it, OCR highlights words (MARIA among them) all inside the band, "Mask the text found" adds a line mask, a second mask is added and resized to the whole band; axe clean. A HEIC photo is previewed with the `compressed` mask problem and no mask tools; its review lists Exif removed. After the upload, both stored instances have every band pixel 0 and every other pixel unchanged, the series metadata records both masks, the HEIC asset is stored as HEIC of the same size without "Rossi" or the camera name, and the viewer decodes it near the source colour; no Blob/URL leaks, no CSP violations, no page errors.
- Full `CI=1 make e2e`: 181 passed, 3 skipped (opt-in), 1 flaky (`formats.spec.ts` NIfTI pairs, the known load flake, passed on retry), `privacy.spec.ts` included.

### Decisions (taken without the owner)

- **Masks only where pixels are stored as they are** (deviation 16): uncompressed DICOM and PNG; compressed DICOM, JPEG, HEIC (and video, slides, waveforms) are refused with a message to convert, consistent with "no conversion at ingest" and a deterministic `prepare`. PNG is re-deflated losslessly (same format).
- **Masks are per series**, applied to every image and frame, clipped to each image; at most 64; kept in the plan for resume and recorded in the series' encrypted metadata, not a plaintext column (no spec §4 change).
- **OCR on demand, in a worker, English only**, with the app serving the WASM and model (no CDN; CSP unchanged). Words under confidence 40 are dropped; the uploader still confirms the pixels.
- **HEIC kept as HEIC**, metadata emptied in place; decoded by libheif (LGPL-3.0, unmodified, loaded on demand) because only Safari decodes HEVC stills.
- **Defacing returns a labelmap proposal**, so the platform needs no new output type.

### Follow-ups

- Producing a defaced copy from an accepted defacing mask (a derived series, or zeroed voxels in the export); the defacing algorithm itself (owner, on a GPU machine; `processors/defacing/README.md`).
- Masks for compressed pixels (would need an explicit, owner-approved conversion), per-image masks, video frames and slides.
- OCR languages other than English; showing OCR across all images of a series at once.
- Italian texts of the new messages (WP-80).

### Gotchas

- Tesseract misreads the synthetic font's digits ("14/83"); tests check for MARIA and that boxes lie in the band, not exact text.
- `isMp4` used to accept any `ftyp` box, so HEIC files went to the video plugin; it now excludes HEIF/AVIF brands (headBytes 64 for both rules).
- Vite pre-bundling must exclude `libheif-js` (its bundle inlines a large WASM) and include the CommonJS `tesseract.js-core` module for the worker.
- After a machine reboot, run `make dev-up` again: `make check` fails with connection refused on 5432 otherwise.
