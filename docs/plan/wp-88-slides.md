# WP-88 · Whole-slide images

- **Status:** partial
- **Phase:** 2 (item 7, item 20, [later-phases.md](later-phases.md))
- **Depends on:** WP-83
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 7, item 20 and the owner's decisions there first)

## Goal

Pathology slides are uploaded, viewed and annotated, including the formats Yggdrasil 3 handled (P5).

## Scope

- Formats: DICOM-WSI, pyramidal TIFF, OME-TIFF, SVS, NDPI, MRXS; flat JPEG/PNG converted to pyramidal TIFF in the browser (wasm-vips); confocal endomicroscopy.
- Encrypted tiles with chunk-range reads; viewer (OpenSeadragon or OpenLayers + geotiff.js) with `slide` selectors.
- Annotation tools on slides (points, polygons, boxes, measurements); GeoJSON export.

## Out of scope

Stain normalisation; slide-level AI.

## Acceptance

- E2E with a small public test slide: upload, pan and zoom, draw a polygon, export GeoJSON.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**Status: partial** (first session, 12 October 2026). Built: tiled pyramidal TIFF slides (Aperio SVS, OME-TIFF, pyramidal TIFF) from upload to export, as the acceptance asks. Remaining (exact list below): DICOM-WSI and confocal endomicroscopy stacks.

**Owner's guidance applied** (12 October 2026, from WP-87): no transcoding at ingest, `prepare` deterministic. So the planned wasm-vips conversions are not built: SVS is read directly (it is a tiled TIFF); NDPI, MIRAX, JPEG 2000 tiles and multi-plane stacks are refused with a message to convert first; flat JPEG/PNG pictures stay the picture modality's (`ygg.image2d`) rather than being converted to pyramidal TIFF. Recorded as architecture §15 deviation 12 and §25.

### What exists now (architecture §25 is the design record; contracts 1.13.0)

- **Contracts 1.13.0** (additive): `annotation/selectors-v1` `slide` space (`SlideSelector`, level-0 pixels, `[0, 0]` the top-left pixel's centre, no frame); `data/entity-meta-v1` asset `slide` (`SlideAssetStructure`, `SlideLevel`); `export/manifest-v1` role `geojson`; `export/native-v1.md` §3 (layout, `.tif`) and new §10 (GeoJSON); fixtures (`selectors-v1` `slide-polygon`, `slide-whole`, invalid `slide-frame`, `slide-3d-point`; `payload-v1` `valid/slide-point.json` (the former `invalid/selector-unknown-space.json`, which now names `mesh`); `entity-meta-v1` `asset-slide`, invalid `asset-slide-no-levels`, `asset-slide-mpp-zero`); changelog in `specs/README.md`.
- **`@yggdrasil/deid/slide`** (`packages/deid/src/slide/`): `tiff.ts` (`Tiff`: TIFF and BigTIFF, both byte orders, directories, SubIFDs, bounded reads over a `ByteSource`; `UnsupportedSlide`), `slide.ts` (`readSlide`: the pyramid, scale, container; `tileIndex`; `tileStream`: JPEG tables spliced, Adobe marker for RGB JPEG tiles), `deid.ts` (`deidentifySlide`, also exported from `@yggdrasil/deid`). Tests `packages/deid/tests/slide.test.ts`; the fixture `packages/deid/tests/slide/slide.svs` (330 KB, made by `node packages/deid/tests/slide/make-fixtures.ts` with ImageMagick; planted names, dates, label and macro pixels) and the test TIFF writer `tests/slide/build.ts`.
- **Ingest:** `@yggdrasil/ingest` format `tiff` (`isTiff`, media type `image/tiff`, risk flag `slide`); the scan reads each TIFF's pyramid by range and rejects `slide-format` (unsupported forms, `.ndpi`) or `unreadable`. The web route refuses `.ndpi` and `.mrxs` where the project takes slides (`isUnreadSlide`, `unrouted: "slide-format"`); message `upload.rejectedSlide`, review flag text `upload.review.flag.slide`.
- **Plugin `plugins/modality-slide`** (`ygg.slide@1`, category `digital-pathology`, layout `slide` = `SlideViewer`), registered in `apps/web/src/plugins.ts`, the E2E stub ingest worker, and `deploy/docker/api.Dockerfile` (descriptor).
- **Viewer** (`packages/cornerstone`): `slide.ts` (camera, level choice, visible tiles, scale bar, `lzwDecode`, `undoPredictor`, `toRgba`; unit tests `tests/slide.test.ts` with libtiff-written LZW strips in `tests/slide/`), `SlideViewer.tsx` (`SlideView`: tile queue, decode, LRU cache of 256 MiB, drawing, `ViewportLike` for `ShapeOverlay`; `slideLayer`: slide ↔ pixel selectors), lazy `SlideViewer` export. Anchors `slide-viewer`, `slide-canvas` (attributes `data-level`, `data-zoom`, `data-cx`, `data-cy`, `data-drawn`), `slide-tools`, `slide-zoom-in`, `slide-zoom-out`, `slide-fit`, `slide-zoom`, `slide-scale`, `slide-load-failed`. Shortcuts `slide.zoom-in` (`=`), `slide.zoom-out` (`-`), `slide.fit` (`r`), `slide.left/right/up/down` (arrows, off while a shape is being edited).
- **Web:** guide step `slide-canvas` (`guide.workspace.slide`); statistics compare slide shapes in one plane (`stats/shapes.ts`); `cornerstone` `viewShape`/`selectorCoords` ignore slide selectors (the layer converts them).
- **SDK export:** `export/geojson.py` (`geometry`, `feature`, `collection`); the worker spools shapes with slide selectors per task, target and reader and writes `geojson/{task}/{target}/{reader}.geojson` in part 1 (role `geojson`), in every export; `.tif` suffix for slide originals (`job.py`). Tests `test_slide_shapes_are_geojson`, `test_geojson_geometries`.
- **Docs:** landing `annotate.md` (slides) and `export.mdx` (`geojson/`).
- **E2E** `apps/web/e2e/slide.spec.ts` (2 tests).

### Verification

- `make check`: green (lint, typecheck, every Vitest suite: web 575 passed, 1 skipped; deid 207; cornerstone 189; pytest 1728 passed, 8 skipped).
- `e2e/slide.spec.ts` (the acceptance), run alone: 3 passed (with the seed). Upload through the real ingest with an NDPI refused and its message, the review's flag and changes, the stored slide's pyramid and scale in the metadata and none of the planted text; pan (drag), zoom (keys, buttons, wheel) with the level switching from 0 to 1 and back, tissue and background colours read from the canvas at the expected places; a polygon drawn with G and three clicks, autosaved as a `slide` selector at the clicked level-0 pixels with measurements in millimetres, drawn again after a reload, submitted; axe; no plaintext Blob, File, object URL or CSP violation under a production CSP; the export through the bundled worker holds the slide (same length, no planted text) and `geojson/tumour/{series}/user-….geojson` with the polygon in corner-origin pixels and its label name.
- `CI=1 make e2e`: 172 passed, 3 skipped (opt-in), 1 flaky (`formats.spec.ts`: the scan of 102 files took over 10 s under load, passed on retry; unrelated).

### Deviations and decisions

- **No OpenSeadragon or OpenLayers** (spec §5 names them): our own canvas renderer, because both fetch tiles by URL (plaintext may never be one) and the shape tools need a viewport they map through; `ShapeOverlay` draws, edits and measures on slides unchanged (deviation 12).
- **Nothing converted at ingest** (owner's guidance): SVS is read as it is; NDPI (single JPEG stream per level), MIRAX (multi-file), JPEG 2000 tiles and stacks of full-size planes are refused with `slide-format`; flat pictures stay `ygg.image2d`.
- **`slide` is a selector space of its own** (the spec's), stored in payloads; inside the viewer the overlay sees pixel selectors of frame 0 (`slideLayer`), so no shape code changed.
- **World units are millimetres** (`mpp` / 1000 per pixel) when the scanner recorded a scale, so lengths and areas are in mm (`scale: spacing`); without one they are pixels. No ROI statistics or probe on slides (the view gives no `values`): the descriptor lists neither the probe nor the Cobb angle.
- **De-identification keeps only the levels**: thumbnails go with labels and macros (a viewer builds its own overview from the coarsest level); ICC profiles go too (colour management is not applied by the viewer).
- **GeoJSON coordinates are corner-origin** (selector + ½), as QuPath and OpenSlide count; the selector itself stays in each feature's properties.

### Remaining (WP-88 is partial)

1. **DICOM-WSI** (VL Whole Slide Microscopy Image Storage, Modality SM): route SM instances to `ygg.slide` (`dicomModalities`), group a series' instances as levels, drop LABEL, OVERVIEW and THUMBNAIL instances at ingest (burned-in text), de-identify with the Annex E profile, asset metadata `slide` from Total Pixel Matrix Columns/Rows, Columns/Rows and the instances' frames; the viewer reads frames by range (Basic or Extended Offset Table, else the fragments' item headers, ideally indexed once), TILED_FULL and TILED_SPARSE (Per-Frame Plane Position); JPEG and JPEG 2000 transfer syntaxes. A `slide` asset structure per level instance, or one structure on the series, needs a contract decision (additive).
2. **Confocal endomicroscopy**: stacks of full-size planes (multi-page TIFF) are refused today; showing them needs a plane index (a `frame` on `slide` selectors, or the video modality for MP4 exports).

### Follow-ups

- JPEG 2000 tiles (Aperio 33003/33005) through the DICOM image loader's OpenJPEG codec; NDPI via restart-marker indexing (OpenSlide's approach).
- Slides over 2 GiB: ingest holds a file whole for de-identification; slide de-identification touches only directories, values and dropped pictures, so it could stream.
- Comments or application segments inside individual JPEG tiles are not scanned (only the shared tables).
- A minimap / overview inset; rotation; a wizard preview sample for slides; Safari without `ImageDecoder` shows the message only (no libjpeg fallback for tiles).
- Italian texts of the new messages (WP-80).

### Gotchas

- `ShapeOverlay` listens for `CORNERSTONE_IMAGE_RENDERED` on the viewport element: `SlideView.draw` dispatches it after every frame.
- The slide view pans on `pointerdown` that the overlay did not cancel: with a shape tool armed the overlay takes the press first (capture phase).
- `node packages/deid/tests/slide/make-fixtures.ts` needs ImageMagick (`magick`); the committed `slide.svs` is what tests use, and its JPEG bytes may differ with another ImageMagick.
