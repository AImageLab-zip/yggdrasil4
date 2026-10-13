# WP-88 · Whole-slide images

- **Status:** done-with-followups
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

**Status: done-with-followups** (second session, 13 October 2026; the first session's notes follow). This session built the two remaining items: **DICOM whole-slide images** and **confocal endomicroscopy stacks** (slides of several planes). Architecture §25 is the design record; contracts **1.14.0**.

### Second session: what exists now

- **Contracts 1.14.0** (additive): `SlideAssetStructure.container` `dicom` and `planes` (≥ 2); `SlideSelector.plane` (zero-based, default 0); `native-v1.md` §10 GeoJSON features carry `plane`. Fixtures `entity-meta-v1` `valid/asset-slide-dicom.json`, `valid/asset-slide-planes.json`, `invalid/asset-slide-one-plane.json`; `selectors-v1` `valid/slide-plane.json`, `invalid/slide-plane-negative.json`. Changelog in `specs/README.md`.
- **Decision: where DICOM slide metadata lives** (the open contract question): per instance. Each SM instance's asset has `dicom` and a `slide` structure describing that instance as a one-level slide (`container` `dicom`); the viewer builds the series' pyramid from its assets, largest first, and `slide` selectors are the largest instance's pixels. No series-level field: assets stay self-describing and immutable, and the viewer reads every instance's header anyway (offset tables, sparse positions).
- **`@yggdrasil/deid/slide` `dicom.ts`** (no DICOM library, shared by ingest and viewer): `readDicomSlide` (header by range: sizes, tiles, frames, transfer syntax and codec, photometric, Image Type flavour, `mpp` from Pixel Measures or Imaged Volume Width, Objective Lens Power, concatenation, TILED_SPARSE positions; `UnsupportedSlide` for syntaxes other than native little endian, JPEG Baseline, JPEG 2000, HTJ2K, more than 8 bits, separate planes, several focal planes or optical paths, tiles off the grid), `dicomFrameIndex` (Basic Offset Table, else Extended, else fragments walked; `basicOnly` for ingest's check), `dicomFrame` (fragments joined; Adobe marker for RGB JPEG), `DicomTileMap` (tile → part and frame; TILED_FULL and sparse, concatenations), `dicomSlideStructure`. `adobeRgb` moved out of `tileStream` for both.
- **TIFF planes:** `readSlide` treats pages of level 0's size as planes, each with its SubIFDs or the chain pages after it as levels (`Slide.planes`; every plane the same levels, else `slide-format`); `deidentifySlide` keeps every plane's images (and each plane page's SubIFDs).
- **De-identification:** the Extended Offset Table, its lengths and the encapsulated length are removed from every de-identified DICOM file (dcmjs rewrites the fragments with a Basic Offset Table); `PROFILE_VERSION` 6. Modality SM gets the risk flag `slide`.
- **Ingest** (`packages/ingest/src/pipeline.ts`): `ygg.slide` takes `dicom` with `dicomModalities: ["SM"]`; the scan leaves out LABEL, OVERVIEW and THUMBNAIL instances (new reject code `slide-label`) and refuses unreadable forms from the header (`slide-format`); `prepare` checks one fragment a frame when there is no Basic Offset Table (dcmjs would split frames wrongly) and writes `slide` beside `dicom` in the asset metadata.
- **Plugin** `ygg.slide@1`: formats `tiff`, `dicom`; profiles `ps3.15-basic` (first, so the wizard's default; TIFF ignores the profile) and `strip-metadata`, with the DICOM options; description and keywords.
- **Viewer:** `packages/cornerstone/src/slideSource.ts` (`slideSource`: a TIFF or DICOM source of encoded tiles: `jpeg`, `codec` (JPEG 2000, HTJ2K) or `raw`; `null` for a sparse level's missing tile); `SlideViewer.tsx` now draws from a source, fills the slide's area with its background (white, black for grey), decodes JPEG with `ImageDecoder` and otherwise (and JPEG 2000, HTJ2K) with the DICOM image loader's `decodeTask` after `startCornerstone()` (so the former "no ImageDecoder" message is gone: Safari decodes slide tiles with libjpeg-turbo), and shows a stack's planes one at a time (`SlideView.plane`, `setPlane`; toolbar group `slide-planes` with `slide-previous-plane`, `slide-plane` ("Plane n of N"), `slide-next-plane`; shortcuts `slide.previous-plane` / `slide.next-plane` on Page Up / Page Down; `data-plane` on `slide-canvas`). `slideLayer` maps `plane` ↔ the overlay's pixel `frame`. `ShapeView.seriesImage` (new) lets `ShapeOverlay` draw series-level shapes on a series of several assets (a DICOM slide's levels).
- **Web:** reject reason `slideLabel` (`upload.rejectedSlideLabel`), `upload.rejectedSlide` and `upload.review.flag.slide` reworded; guide step `slide-planes` (`guide.workspace.slidePlanes`); statistics compare slide shapes per plane.
- **SDK export:** `geojson.feature` adds `plane` to the properties when the selector names one (`test_geojson_feature_names_its_plane`).
- **Fixtures:** `packages/deid/tests/slide/dicom/` (made by `node packages/deid/tests/slide/make-dicom-fixtures.ts`: level 0 JPEG TILED_FULL with a Basic Offset Table from `slide.svs`'s tiles, level 1 lossless JPEG 2000 (ImageMagick/OpenJPEG) TILED_SPARSE without an offset table, level 2 native, a label and an overview; planted identifiers); `tests/slide/build-dicom.ts` (a small Part 10 writer: Basic, Extended or no offset table, fragments per frame, implicit VR); `tests/slide/tissue.ts` (the shared tissue drawing). Tests `packages/deid/tests/slide-dicom.test.ts`, `slide.test.ts` (stack planes), `packages/ingest/tests/pipeline.test.ts` (whole-slide images), `packages/cornerstone/tests/slideSource.test.ts`.
- **E2E** `apps/web/e2e/slide-dicom.spec.ts` (2 tests): the DICOM slide uploaded through the real ingest (label and overview left out with their message, review flag, stored instances' `slide` and `mpp` 0.5 / 1 / 2, no planted text), zooming from level 0 (JPEG) to 1 (sparse JPEG 2000, its 4 tiles drawn) to 2 (native) with tissue colours checked, a polygon autosaved as a `slide` selector and drawn after a reload, no plaintext leak or CSP violation; a 3-plane TIFF stack: "Plane 1 of 3", Page Down / the button / Page Up switch planes (grey values read from the canvas), a polygon on plane 2 saved with `plane: 1`, hidden on plane 1, shown again on plane 2.
- **Docs:** architecture §25 (DICOM, planes, decision), deviation 12 updated; landing `annotate.md` and `export.mdx`.

### Second session: verification

- `make check`: green (lint, typecheck, every Vitest suite: web 575 passed, 1 skipped; deid 215; cornerstone 191; ingest 39; pytest 1734 passed, 8 skipped).
- `e2e/slide-dicom.spec.ts` (2 tests) and `e2e/slide.spec.ts` (2 tests), run alone with the seed: all passed.
- `CI=1 make e2e`: 173 passed, 3 skipped (opt-in), 1 flaky (`formats.spec.ts`, passed on retry, the known load flake), 1 failed: `keys.spec.ts` "a device key whose slot is gone…" (a strict-mode locator found two other device slots on the shared account in the full run); unrelated to slides, and `e2e/keys.spec.ts` run alone passes 11/11.

### Second session: deviations and decisions

- **Per-instance slide metadata** (above) rather than a series-level structure.
- **Thumbnail instances are left out** with labels and overviews (as TIFF thumbnails), though a DICOM THUMBNAIL holds no label: viewers draw from the coarsest level.
- **Several focal planes or optical paths in a DICOM instance are refused** (`slide-format`), rather than shown as planes: their frame order (TILED_FULL by focal plane then optical path, or per-frame Z offsets and optical path IDs when sparse) is not built; TIFF stacks are.
- **No conversion at ingest** (owner): DICOM frames are kept as encoded (dcmjs re-fragments them but never transcodes), so `prepare` stays deterministic; frames of an instance without a Basic Offset Table must be one fragment each, else the instance is refused rather than repaired.
- **Confocal stacks are planes of a slide**, not videos: a multi-page TIFF of full-size planes shows plane by plane in the slide viewer; an MP4 export of a probe-based endomicroscope stays the video modality's.

### Second session: follow-ups

- JPEG 2000 TIFF tiles (Aperio 33003/33005) could now go through the same `decodeTask` path (33003 needs its YCbCr components converted); NDPI via restart markers.
- DICOM focal planes and optical paths as planes; concatenations are read but not tested with a real multi-part level.
- Headers of every DICOM instance are read when a slide opens; a very large sparse level's per-frame groups (100 000 frames) are parsed whole.
- Slides over 2 GiB (ingest holds a file whole); a wizard preview sample; a minimap; Italian texts (WP-80).
- The first session's other follow-ups below stand, except Safari's JPEG tiles (now decoded by libjpeg-turbo).

### Second session: gotchas

- The scan tells label and overview instances apart by Image Type's third value from the header it already parsed (`fileInfo`'s `ImageType` split attribute) before reading the slide header, so a label in an unsupported syntax is still `slide-label`.
- dcmjs ignores the Extended Offset Table when it reads, and treats each fragment as a frame without a Basic Offset Table; `readDicomSlide` reads the Extended table for viewers, `dicomFrameIndex(…, { basicOnly: true })` mirrors dcmjs for ingest's check.
- Fragments are padded to an even length: a JPEG frame may end with one zero byte after EOI (decoders ignore it).
- `make-dicom-fixtures.ts` needs ImageMagick with OpenJPEG for the JPEG 2000 tiles; the committed files are what tests use.



### First session (12 October 2026)

**Status then: partial.** Built: tiled pyramidal TIFF slides (Aperio SVS, OME-TIFF, pyramidal TIFF) from upload to export, as the acceptance asks. Remaining (exact list below): DICOM-WSI and confocal endomicroscopy stacks.

**Owner's guidance applied** (12 October 2026, from WP-87): no transcoding at ingest, `prepare` deterministic. So the planned wasm-vips conversions are not built: SVS is read directly (it is a tiled TIFF); NDPI, MIRAX, JPEG 2000 tiles and multi-plane stacks are refused with a message to convert first; flat JPEG/PNG pictures stay the picture modality's (`ygg.image2d`) rather than being converted to pyramidal TIFF. Recorded as architecture §15 deviation 12 and §25.

#### What exists now (architecture §25 is the design record; contracts 1.13.0)

- **Contracts 1.13.0** (additive): `annotation/selectors-v1` `slide` space (`SlideSelector`, level-0 pixels, `[0, 0]` the top-left pixel's centre, no frame); `data/entity-meta-v1` asset `slide` (`SlideAssetStructure`, `SlideLevel`); `export/manifest-v1` role `geojson`; `export/native-v1.md` §3 (layout, `.tif`) and new §10 (GeoJSON); fixtures (`selectors-v1` `slide-polygon`, `slide-whole`, invalid `slide-frame`, `slide-3d-point`; `payload-v1` `valid/slide-point.json` (the former `invalid/selector-unknown-space.json`, which now names `mesh`); `entity-meta-v1` `asset-slide`, invalid `asset-slide-no-levels`, `asset-slide-mpp-zero`); changelog in `specs/README.md`.
- **`@yggdrasil/deid/slide`** (`packages/deid/src/slide/`): `tiff.ts` (`Tiff`: TIFF and BigTIFF, both byte orders, directories, SubIFDs, bounded reads over a `ByteSource`; `UnsupportedSlide`), `slide.ts` (`readSlide`: the pyramid, scale, container; `tileIndex`; `tileStream`: JPEG tables spliced, Adobe marker for RGB JPEG tiles), `deid.ts` (`deidentifySlide`, also exported from `@yggdrasil/deid`). Tests `packages/deid/tests/slide.test.ts`; the fixture `packages/deid/tests/slide/slide.svs` (330 KB, made by `node packages/deid/tests/slide/make-fixtures.ts` with ImageMagick; planted names, dates, label and macro pixels) and the test TIFF writer `tests/slide/build.ts`.
- **Ingest:** `@yggdrasil/ingest` format `tiff` (`isTiff`, media type `image/tiff`, risk flag `slide`); the scan reads each TIFF's pyramid by range and rejects `slide-format` (unsupported forms, `.ndpi`) or `unreadable`. The web route refuses `.ndpi` and `.mrxs` where the project takes slides (`isUnreadSlide`, `unrouted: "slide-format"`); message `upload.rejectedSlide`, review flag text `upload.review.flag.slide`.
- **Plugin `plugins/modality-slide`** (`ygg.slide@1`, category `digital-pathology`, layout `slide` = `SlideViewer`), registered in `apps/web/src/plugins.ts`, the E2E stub ingest worker, and `deploy/docker/api.Dockerfile` (descriptor).
- **Viewer** (`packages/cornerstone`): `slide.ts` (camera, level choice, visible tiles, scale bar, `lzwDecode`, `undoPredictor`, `toRgba`; unit tests `tests/slide.test.ts` with libtiff-written LZW strips in `tests/slide/`), `SlideViewer.tsx` (`SlideView`: tile queue, decode, LRU cache of 256 MiB, drawing, `ViewportLike` for `ShapeOverlay`; `slideLayer`: slide ↔ pixel selectors), lazy `SlideViewer` export. Anchors `slide-viewer`, `slide-canvas` (attributes `data-level`, `data-zoom`, `data-cx`, `data-cy`, `data-drawn`), `slide-tools`, `slide-zoom-in`, `slide-zoom-out`, `slide-fit`, `slide-zoom`, `slide-scale`, `slide-load-failed`. Shortcuts `slide.zoom-in` (`=`), `slide.zoom-out` (`-`), `slide.fit` (`r`), `slide.left/right/up/down` (arrows, off while a shape is being edited).
- **Web:** guide step `slide-canvas` (`guide.workspace.slide`); statistics compare slide shapes in one plane (`stats/shapes.ts`); `cornerstone` `viewShape`/`selectorCoords` ignore slide selectors (the layer converts them).
- **SDK export:** `export/geojson.py` (`geometry`, `feature`, `collection`); the worker spools shapes with slide selectors per task, target and reader and writes `geojson/{task}/{target}/{reader}.geojson` in part 1 (role `geojson`), in every export; `.tif` suffix for slide originals (`job.py`). Tests `test_slide_shapes_are_geojson`, `test_geojson_geometries`.
- **Docs:** landing `annotate.md` (slides) and `export.mdx` (`geojson/`).
- **E2E** `apps/web/e2e/slide.spec.ts` (2 tests).

#### Verification

- `make check`: green (lint, typecheck, every Vitest suite: web 575 passed, 1 skipped; deid 207; cornerstone 189; pytest 1728 passed, 8 skipped).
- `e2e/slide.spec.ts` (the acceptance), run alone: 3 passed (with the seed). Upload through the real ingest with an NDPI refused and its message, the review's flag and changes, the stored slide's pyramid and scale in the metadata and none of the planted text; pan (drag), zoom (keys, buttons, wheel) with the level switching from 0 to 1 and back, tissue and background colours read from the canvas at the expected places; a polygon drawn with G and three clicks, autosaved as a `slide` selector at the clicked level-0 pixels with measurements in millimetres, drawn again after a reload, submitted; axe; no plaintext Blob, File, object URL or CSP violation under a production CSP; the export through the bundled worker holds the slide (same length, no planted text) and `geojson/tumour/{series}/user-….geojson` with the polygon in corner-origin pixels and its label name.
- `CI=1 make e2e`: 172 passed, 3 skipped (opt-in), 1 flaky (`formats.spec.ts`: the scan of 102 files took over 10 s under load, passed on retry; unrelated).

#### Deviations and decisions

- **No OpenSeadragon or OpenLayers** (spec §5 names them): our own canvas renderer, because both fetch tiles by URL (plaintext may never be one) and the shape tools need a viewport they map through; `ShapeOverlay` draws, edits and measures on slides unchanged (deviation 12).
- **Nothing converted at ingest** (owner's guidance): SVS is read as it is; NDPI (single JPEG stream per level), MIRAX (multi-file), JPEG 2000 tiles and stacks of full-size planes are refused with `slide-format`; flat pictures stay `ygg.image2d`.
- **`slide` is a selector space of its own** (the spec's), stored in payloads; inside the viewer the overlay sees pixel selectors of frame 0 (`slideLayer`), so no shape code changed.
- **World units are millimetres** (`mpp` / 1000 per pixel) when the scanner recorded a scale, so lengths and areas are in mm (`scale: spacing`); without one they are pixels. No ROI statistics or probe on slides (the view gives no `values`): the descriptor lists neither the probe nor the Cobb angle.
- **De-identification keeps only the levels**: thumbnails go with labels and macros (a viewer builds its own overview from the coarsest level); ICC profiles go too (colour management is not applied by the viewer).
- **GeoJSON coordinates are corner-origin** (selector + ½), as QuPath and OpenSlide count; the selector itself stays in each feature's properties.

#### Remaining then (both built in the second session)

1. **DICOM-WSI** (VL Whole Slide Microscopy Image Storage, Modality SM): route SM instances to `ygg.slide` (`dicomModalities`), group a series' instances as levels, drop LABEL, OVERVIEW and THUMBNAIL instances at ingest (burned-in text), de-identify with the Annex E profile, asset metadata `slide` from Total Pixel Matrix Columns/Rows, Columns/Rows and the instances' frames; the viewer reads frames by range (Basic or Extended Offset Table, else the fragments' item headers, ideally indexed once), TILED_FULL and TILED_SPARSE (Per-Frame Plane Position); JPEG and JPEG 2000 transfer syntaxes. A `slide` asset structure per level instance, or one structure on the series, needs a contract decision (additive).
2. **Confocal endomicroscopy**: stacks of full-size planes (multi-page TIFF) are refused today; showing them needs a plane index (a `frame` on `slide` selectors, or the video modality for MP4 exports).

#### Follow-ups

- JPEG 2000 tiles (Aperio 33003/33005) through the DICOM image loader's OpenJPEG codec; NDPI via restart-marker indexing (OpenSlide's approach).
- Slides over 2 GiB: ingest holds a file whole for de-identification; slide de-identification touches only directories, values and dropped pictures, so it could stream.
- Comments or application segments inside individual JPEG tiles are not scanned (only the shared tables).
- A minimap / overview inset; rotation; a wizard preview sample for slides; Safari without `ImageDecoder` shows the message only (no libjpeg fallback for tiles).
- Italian texts of the new messages (WP-80).

#### Gotchas

- `ShapeOverlay` listens for `CORNERSTONE_IMAGE_RENDERED` on the viewport element: `SlideView.draw` dispatches it after every frame.
- The slide view pans on `pointerdown` that the overlay did not cancel: with a shape tool armed the overlay takes the press first (capture phase).
- `node packages/deid/tests/slide/make-fixtures.ts` needs ImageMagick (`magick`); the committed `slide.svs` is what tests use, and its JPEG bytes may differ with another ImageMagick.
