# WP-85 · Photo editing: crop, mirror, rotate

- **Status:** done-with-followups
- **Phase:** 2 (item 20, [later-phases.md](later-phases.md))
- **Depends on:** WP-83
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 20 and the owner's decisions there first)

## Goal

Readers crop, mirror and rotate photos as a stored transform; shapes follow and the encrypted original is untouched (P7).

## Scope

- A per-image display transform (crop rectangle, flips, 90° and free rotation) stored as an encrypted small object, versioned like annotations.
- Viewer and every annotation tool apply it; existing shapes and masks stay in original image coordinates and follow the transform.
- Export carries the transform and, optionally, transformed copies.

## Out of scope

Pixel editing of originals.

## Acceptance

- E2E: rotate and crop a photo, draw a polygon, reload: the polygon sits on the same anatomy; export coordinates are in original space.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists now** (architecture §23 is the design record)

- **Contracts (specs 1.9.0, additive):** `data/entity-meta-v1` series `transforms` (`DisplayTransform`: `asset`, `frame`, `mirror`, `rotation` in [0, 360) clockwise, `crop` `{x, y, width, height}` on the turned image's bounding box), applied in that order to the image displayed upright (EXIF first). Fixtures: `valid/series-transformed.json`, `invalid/series-transform-{rotation-full-turn,crop-empty}.json`. `export/native-v1.md` §3 notes that `series.json` carries them.
- **Camera math** (`packages/cornerstone/src/transform.ts`, `tests/transform.test.ts`): `exifMatrix`, `displayMap` (stored pixel ↔ canvas), `fittedCamera` (view-up, normal, focal point and parallel scale that show the crop or the whole turned picture), `shownCorners`, and the edits `turned`, `mirrored`, `withRotation`, `cropped`, `uncropped` (canonical form: a mirror on screen toggles `mirror` and reverses the turn; turning or mirroring drops the crop).
- **Viewer** (`StackViewer.tsx`): `present()` sets the camera itself for a transformed image, and keeps doing so for every image once it has (Cornerstone re-applies its own presentation on each new image); Reset returns to the transformed view. `PictureTransform.tsx`: `PictureTools` (toolbar toggle `picture-edit`, panel `picture-panel` with rotate left/right, mirror left-right/top-bottom, a free angle field, crop by dragging on screen, remove the crop, show the original; every change stored at once) and `CropMask` (black outside the crop, under masks and shapes).
- **viewer-shell:** `ShapeLayer.transform(assetId, frame)` and `setTransform(seriesId, assetId, frame, transform | null)`; type `PictureTransform`.
- **Web:** `apps/web/src/annotate/transform.ts` (`transformOf`, `withTransform`, `storeTransform`: the series' next `enc_meta` revision, as calibrations); the workspace passes them to the shape layer (`setTransform` only for members with `data.upload` on an active project); guide step `stack-picture` (`guide.workspace.picture`), shown where the anchor is.
- **E2E** `apps/web/e2e/photo-transforms.spec.ts`.

**Verification**

- `make check`: green (lint, typecheck, every Vitest suite incl. the new `transform.test.ts` files, pytest 1647 passed and 8 skipped).
- `e2e/photo-transforms.spec.ts` (2 tests): a quarter turn and a mirror move the rendered markers where expected and are stored at once in the series' metadata; a crop dragged on screen is stored as `{1.5, 1.5, 29, 29}` on the turned canvas, the view fits it and the mask shows; a polygon drawn on the transformed picture is stored in original pixels and, after a reload, is drawn on the same pixels under the same transform; axe on the open panel and after the reload; the stored image is unchanged; an export through the bundled worker holds the transform in `series.json` and the polygon's original pixel coordinates in its task table.
- `make e2e`: 168 passed, 3 skipped (opt-in).

**Deviations and decisions**

- **Shared per image, not per reader:** the transform lives in the series' metadata (like WP-83's calibrations), versioned by the metadata revision (bound in the AAD) rather than an annotation's revision history. Only members with `data.upload` change it (the series `PATCH` is theirs; it changes every reader's view); readers without it see the transform but get no tools. No API operation was added, so no authz sweep gate or a11y route changed.
- **Pictures only:** series placed in patient space (DICOM with position and orientation) are never transformed; volumes are not affected.
- **Transformed copies in exports are not written** (the export worker is standard library only and decodes no images): the WP's "optionally, transformed copies" is a follow-up. The export carries the transform and the originals, and selectors stay in original pixels.

**Follow-ups**

- Optional transformed copies of pictures in the export (an export parameter, and an image library in the worker, or done by the admin's browser).
- An owner decision could open transforms (and calibration) to `annotations.write`.
- Italian texts of the new messages (WP-80).

**Gotchas**

- Cornerstone's `resetCamera` keeps the current view-plane normal and `setViewPresentation` works relative to its own flip flags: once a transform is shown, never go back to `exifPresentation` in that viewer; `present(true)` re-applies the full camera.
- The transform's crop is in canvas pixels with edges at whole numbers; stored pixel positions (`PixelFrame`) have centres at whole numbers (`displayMap` adds the half pixel).
