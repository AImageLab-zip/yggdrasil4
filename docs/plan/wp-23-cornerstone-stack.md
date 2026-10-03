# WP-23 · Cornerstone core and stack viewers

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-12, WP-20, WP-22
- **Spec:** §5 (viewers, decrypting loader), §12 (precision tools, dark canvas); `docs/architecture.md` §4.7, §11

## Goal

Production Cornerstone3D integration, plus stack viewing for both volume series and 2D images.

## Scope

- **`packages/cornerstone`:**
  - initialisation (rendering engine lifecycle, codecs and workers);
  - production decrypting image loaders based on the WP-12 findings: DICOM instances, and PNG/JPEG decoded with `createImageBitmap` into pixel data;
  - helpers to wire tool groups.
- **Stack viewer**, registered by both modality plugins:
  - window/level presets, pan and zoom;
  - nearest-neighbour sampling at high zoom, a magnifier loupe, a crosshair cursor;
  - a millimetre scale bar and orientation markers;
  - EXIF orientation for photos.
- **Shell integration:** toolbar slots, shortcuts and undo hooks.

## Out of scope

MPR and multi-sequence layouts (WP-24), and annotation tools (WP-27, WP-28).

## Acceptance

- The seed CT and PNG display, verified by Playwright pixel checks.
- An instrumented test proves no plaintext goes through Blobs or object URLs.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
