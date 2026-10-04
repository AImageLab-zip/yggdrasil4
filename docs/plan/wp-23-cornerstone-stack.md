# WP-23 · Cornerstone core and stack viewers

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-12, WP-20
- **Spec:** §5 (viewers, decrypting loader), §12 (precision tools, dark canvas); `docs/architecture.md` §4.7, §11

## Goal

Production Cornerstone3D integration, plus stack viewing for both volume series and 2D images. (G1 dropped the dependency on WP-22: the seed already holds a CT series, an MR NIfTI and a PNG, written as `entity-meta-v1` by WP-19.)

## Inputs from earlier WPs

- WP-12 (`docs/spikes/cs3d-loaders.md`, `apps/web/spike/`): the `ygg:<asset UUID>` image loader (`prefetchPart10Instance` + `wadouri.loadImageFromNaturalizedMetadata`), the NIfTI worker, Vite `optimizeDeps` and `worker.format: "es"`, and the Playwright pixel checks. Gotchas: a worker-only dependency missing from `optimizeDeps.include` reloads the page in dev; local volumes need `invalidate()`; no colon in volume IDs; compare grey levels within ±5 on SwiftShader.
- WP-19: the decrypting loader in the crypto worker (`readAsset`, ranges). WP-20: viewer slots, shortcuts, undo.
- Encoded PNG and JPEG cannot go through `createImageBitmap` or `<img>` without a Blob or URL (`docs/architecture.md` §11).

## Scope

- **`packages/cornerstone`:**
  - initialisation (rendering engine lifecycle, codecs and workers), in a lazily loaded chunk;
  - production decrypting image loaders: DICOM instances through the WP-19 loader, and PNG/JPEG decoded from ArrayBuffers (pick WebCodecs `ImageDecoder` or a worker decoder; record the choice in `docs/architecture.md` §11);
  - a cache policy and helpers to wire tool groups.
- **Stack viewer**, registered by both modality plugins:
  - window/level presets, pan and zoom;
  - nearest-neighbour sampling at high zoom, a magnifier loupe, a crosshair cursor;
  - a millimetre scale bar and orientation markers;
  - EXIF orientation for photos (from the WP-18 metadata).
- **Shell integration:** toolbar slots, shortcuts and undo hooks.
- **Clean-up:** turn the spike test into the loader test, delete `apps/web/spike/`, and drop dependencies left unused.

## Out of scope

MPR, volumes and multi-sequence layouts (WP-24), and annotation tools (WP-27, WP-28).

## Acceptance

- The seed CT and PNG display, verified by Playwright pixel checks.
- An instrumented test proves no plaintext goes through Blobs or object URLs, under a CSP without `blob:` or `'unsafe-eval'`.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **`packages/cornerstone`** (`@yggdrasil/cornerstone`; the only package importing `@cornerstonejs/*`, now with `@cornerstonejs/tools` 5.11.4):
  - `index.ts` → `lazy.tsx`: `StackViewer` (a `lazy` component in `Suspense`) and `purgeViewers()`. Nothing Cornerstone loads until a viewer mounts; the production build puts it in an `engine-*.js` chunk (3.5 MB, 0.96 MB gzip) while the app's main chunk stays at 372 kB.
  - `engine.ts`: `startCornerstone()` once per page (core, DICOM image loader with 1–4 decode workers, tools with `WindowLevel`, `Pan`, `Zoom`, `StackScroll`, `Magnify`, the `ygg:` loader, one `RenderingEngine` "ygg", cache 512 MiB, the tools' cursors off), `renderingEngine()`, `purge()`.
  - `loader.ts`: the `ygg:` image loader. `registerSource(assetId, { mediaType, read })`, `imageIdOf({ assetId, frame })` (`ygg:<id>` or `ygg:<id>?frame=<n>`), `releaseAsset(assetId, imageIds)`, `releaseAll()`. DICOM: `prefetchPart10Instance` + `wadouri.loadImageFromNaturalizedMetadata`; PNG/JPEG: `decode.ts` and a metadata provider of its own (pixel module, a plane with only rows and columns, modality `OT`).
  - `decode.ts`: `decodeImage(bytes, mediaType)` with WebCodecs `ImageDecoder` → OffscreenCanvas → `pixelsFromRgba` (alpha dropped; all-grey pictures become one sample); `NoImageDecoderError`.
  - `stack.ts` (pure, unit-tested): `stackImages` (DICOM sorted along the slice normal from `imagePositionPatient`/`imageOrientationPatient`, then Instance Number, then upload order; one image per frame), `orientationLabel`, `edgeLabels(viewUp, viewPlaneNormal)`, `exifPresentation(orientation)`, `scaleBar(mmPerPixel, maxPixels)`, `windowPresets(modality)` (CT: soft tissue, lung, bone, brain), `NEAREST_FROM` (2 screen pixels per image pixel).
  - `StackViewer.tsx`: one stack viewport and tool group per viewer, starting on the middle image. Toolbar group (`ToolbarGroup`): tool radio group (window/level, pan, zoom, magnifier), window presets menu (image default + CT presets), reset. Mouse: primary = the chosen tool, middle = pan, right = zoom, wheel = scroll. Overlays: image position, window (`W … L …`, through Cornerstone's `windowLevel` conversion), a millimetre scale bar (when Cornerstone has pixel spacing), orientation letters (when the asset has `imageOrientationPatient`). Interpolation switches to NEAREST from `NEAREST_FROM`. EXIF orientation is applied with `setViewPresentation`. Window presets and reset go on the shell's undo stack (presets restore the window only, reset the camera too). A slice that fails to load shows `stack-load-failed` without closing the viewer; unsupported formats (NIfTI, NRRD) say so.
  - `testHooks.ts`: `exposeViewer` registers `{ count, index, setIndex, render, interpolation, sampleWorld, sampleImage }` under the series ID in `globalThis.__yggViewers`, only when the page defines that object.
- **`@yggdrasil/plugin-api`:** `ViewerProps` extends `ViewerData` (`assets: ViewerAsset[]` with `{ id, meta: AssetMeta }`, `read(assetId, start?, end?)`). **`@yggdrasil/viewer-shell`:** `ViewerSlot` takes `data: ViewerData` and passes it on.
- **Plugins:** `ygg.volume@1` registers `viewers: { stack: StackViewer }`, `ygg.image2d@1` `{ single: StackViewer }`. A manifest entry with layout `mpr` falls back to `stack` until WP-24.
- **`apps/web`:** `pages/Workspace.tsx` has `SeriesViewer` (lists the series with `seriesAssetsQuery`, builds `read` over `assetLoader(projectId).read`, warns `viewer-unreadable` when some assets did not decrypt). `data/assets.ts` calls `purgeViewers()` in its `onLock`. `vite.config.ts` names Cornerstone's packages as `@yggdrasil/cornerstone > …` (and adds `dicom-parser`). The message extractor and Tailwind read `packages/cornerstone/src`. `apps/web/spike/`, `e2e/cs3d-spike.spec.ts` and the dev dependencies `@cornerstonejs/{core,dicom-image-loader,metadata,utils}`, `dicom-parser`, `nifti-reader-js` and `events` are gone from `apps/web` (`events` moved to `packages/cornerstone`; `dicom-parser` and `nifti-reader-js` left the catalog).
- **Seed helpers:** `orientationPng(orientation?)` and `ORIENTATION_PNG` in `scripts/seed/synthetic.ts` (red and blue markers at the stored top corners, an `eXIf` chunk).
- **E2E:** `e2e/viewer.ts` (`enableViewerHooks`, `viewerHook`, `instrumentPlaintext`, `leaks`, `strictCsp`, `LOCAL_SERVICES_ARGS`); `e2e/viewer.spec.ts` (the loader test); the seeded workspace tests in `projects.spec.ts` now open the viewer.
- **Guide anchors:** `stack-viewer` (`data-state` loading, ready, error), `stack-tools`, `stack-tool-window-level|pan|zoom|magnify`, `stack-window`, `stack-reset`, `stack-canvas`, `stack-position`, `stack-voi`, `stack-scale`, `stack-orientation-top|bottom|left|right`, `stack-load-failed`, `viewer-unreadable`.
- **Shortcuts:** `stack.window-level` W, `stack.pan` H, `stack.zoom` Z, `stack.magnify` M, `stack.reset` R, `stack.previous` ↑, `stack.next` ↓ (group "Image viewer").

**Verification**

- `make check` green (Vitest: cornerstone 12, web 101, viewer-shell 22, scripts 7, …; pytest 646). `make gen`: no drift. `vite build`: Cornerstone only in the lazy chunk; codecs and the decode worker emitted as assets.
- **Seed CT** (`projects.spec.ts`, Ada): image 8 of 16, `W 400 L 40`; grey levels at image pixels: air < 5, spine (700 HU) > 250, lesion (120 HU) and soft tissue within ±10 of the expected window value; patient right on the screen's left, anterior up, letters A/P/R/L; ↓ moves to image 9; the Lung preset (`W 1500 L -600`) undone with Ctrl+Z and redone with Ctrl+Shift+Z; R resets; a primary-button drag changes the window; M plus a press shows the loupe; crosshair cursor on the canvas; NEAREST sampling; axe clean; no binary Blob or object URL.
- **Seed PNG** (Chiara): lesion and skin colours within ±8; no scale bar or orientation letters; axe clean.
- **Loader test** (`viewer.spec.ts`): a fresh project receives, through the real upload and ingest, a 16-slice CT encoded as **JPEG-LS** (decoded by the WASM codec in the decode worker) and two PNGs with EXIF orientations **6 and 7**; the CT shows the expected grey levels on images 8 and 1; each PNG's red and blue markers land where its orientation puts them (both on the right; red above for 6, below for 7). The whole test (sign-in, upload, viewing) runs under `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' <hashes of the dev server's inline scripts>; worker-src 'self'; …` with **no `blob:` and no `'unsafe-eval'`**, and records no binary Blob or File, no object URL, no CSP violation and no page or console error.
- `make e2e`: 36/36 (the viewer tests replace the spike test).

**Decisions and deviations**

- **NIfTI and NRRD stay with WP-24.** The spike's follow-up gave WP-23 the NIfTI/NRRD worker, but the G1 WP files put volume loading in WP-24 and keep WP-23 to DICOM and PNG/JPEG; the stack viewer says it cannot show `nifti` (the seed MR series shows that note). The spike's NIfTI worker and test steps are in git history (`c0ace70`) and `docs/spikes/cs3d-loaders.md` points there.
- **`ImageDecoder` without fallback** (architecture §11): Safari lacks it at the time of writing; such browsers get a message, never a Blob.
- **EXIF as a camera turn**, so pixel coordinates stay those of the stored file (architecture §11).
- **Undo** covers window presets and reset; drags (window/level, pan, zoom) are not pushed, so the stack WP-26–28 share is not flooded with view changes.
- **Test hooks in production code**, inert unless a test defines `globalThis.__yggViewers`: pixel positions cannot be computed robustly from outside Cornerstone.
- **The strict CSP is injected per test** (`strictCsp`), not set on the dev server, so other specs are unaffected; production headers remain WP-36's.

**Follow-ups**

- **WP-24:** volume loading (NIfTI/NRRD worker from `c0ace70`, DICOM volumes from `stackImages`' order or the spike's `createAndCacheVolume` path) and MPR in this package; reuse `startCornerstone`, `registerSource`/`releaseAsset`, `edgeLabels` and `windowPresets`; register `mpr` (and `mpr-3d`) viewers in `ygg.volume@1`.
- **WP-27/WP-28:** annotation tools join the viewer's tool group; the primary-button tool choice is `selectTool` in `StackViewer.tsx`; keys W, H, Z, M, R and the arrows are taken.
- **WP-36:** worker scripts need `'wasm-unsafe-eval'` (crypto worker, decode worker); no `blob:` is needed anywhere the viewer runs.
- **Untested paths:** multi-frame and colour DICOM, JPEG baseline/2000/HTJ2K DICOM, JPEG pictures (same `ImageDecoder` path as PNG), EXIF orientations other than 6 and 7 (unit-tested mapping only). Radiographs without `ImageOrientationPatient` get no orientation letters (Patient Orientation (0020,0020) could provide them). 16-bit PNGs are shown at 8 bits.
- **Memory:** an open DICOM series is held as Part 10 buffers and decoded frames, plus the loader's 256 MiB chunk LRU; dropping instances' pixel data after decoding (spike suggestion) was not done because a cache eviction would then need the file again.

**Gotchas**

- Cornerstone gives the viewport element `tabindex=-1` and cancels every key typed into it, and the tools cancel `mousedown` (so a click would not move the focus): the viewer removes the `tabindex` and blurs the active element on `pointerdown`, or shell shortcuts die after a click on the image.
- The tools build SVG cursors as object URLs even with `useCursors` off; `instrumentPlaintext` ignores object URLs of text-only Blobs for that reason. Cornerstone also writes an inline `cursor` on the element, so the crosshair is set on its `canvas` children.
- A document fulfilled by `page.route` has no address space, and Chrome's Local Network Access checks then block its requests to localhost services (Vite's websocket, Garage): specs using `strictCsp` run with `LOCAL_SERVICES_ARGS`. Route only the app's own origin, or cross-origin PUTs lose CORS.
- In Playwright, a mouse press at exactly the previous click's position, with no movement in between, did not reach the magnifier; tests move the mouse first.
- `viewport.hasPixelSpacing` is read through a cast (not in the public types).
- React StrictMode mounts viewers twice in dev: viewport and tool-group IDs come from a module counter.
