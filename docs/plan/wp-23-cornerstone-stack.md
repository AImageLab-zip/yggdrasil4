# WP-23 · Cornerstone core and stack viewers

- **Status:** todo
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

_To be written by the session that executes this WP._
