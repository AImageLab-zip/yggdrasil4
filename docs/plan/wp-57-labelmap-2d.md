# WP-57 · 2D labelmaps I: selector, storage and display

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-51; after WP-54g (the last export WP)
- **Spec:** §5 (2D image modality), §6 (segmentation), §12; `specs/annotation/selectors-v1.schema.json` (`pixel`); `specs/geometry/volume-v1.md` §6; `docs/architecture.md` §11

## Goal

Labelmap tasks work on 2D images (asset level, `pixel` selector): masks are stored, loaded and shown on the stack viewer, read-only first.

## Inputs from earlier WPs

- WP-28: the labelmap body is `{ mask: { asset, encoding: "nifti+gzip" }, segments: [{ value, label }] }`; the selector is `voxel` without geometry, or `pixel` for 2D. Only volume labelmaps exist (`apps/web/src/annotate/labelmaps.ts`, `LabelmapTaskField.tsx`, `packages/cornerstone/src/LabelmapOverlay.tsx`, `labelmapFile.ts`); the field says 2D is not supported (WP-28, WP-37 handoffs).
- WP-51: labelmap device drafts and the `beforeLock` flush, which 2D masks must use too.
- WP-42: labelmaps are parsed in a worker with inflation caps.

## Scope

- Define the 2D mask file (a NIfTI with one slice in the image's pixel grid, or as `volume-v1.md` §6 implies for 2D) and record it in `specs/geometry/` (additive, changelog).
- `LabelmapStore` handles asset-level masks keyed by image; loading, display (overlay on the stack viewer with segment colours and opacity) and the segment list for an existing mask, including processor-written ones.
- The task field enables 2D labelmap tasks in the manifest editor (rule 3 / plugin descriptors as needed).
- Autosave paths (device draft, server) are shared with volume masks.

## Out of scope

Painting tools on the stack viewer (WP-58).

## Acceptance

- Vitest: a 2D mask round-trips through write and read with the image's pixel grid; a mask whose grid does not match the image is refused.
- E2E: a processor- or seed-written 2D mask on a PNG or DX image shows on the stack viewer with its segments; toggling visibility and opacity works.
- `make check` (contracts tests in both languages if a spec changed) and `make e2e` are green.

## Handoff notes

**What exists**

- **Contract** (`specs/geometry/volume-v1.md` §6, "2D targets", additive; changelog "Unreleased" in `specs/README.md`, no schema change): an asset-level mask (`pixel` selector) lies on the image's **pixel grid**: `W` × `H` × 1 from the stored image's Columns × Rows or width × height (before EXIF orientation), frame 0 or the selector's `frame`, unit spacing, RAS affine `diag(−1, −1, 1)`; readers refuse other dimensions or `K ≠ 1`. TypeScript: `pixelGeometry(w, h)` and `assetPixelGeometry(meta)` in `@yggdrasil/cornerstone/labelmap`; Python SDK: `Geometry.pixel(width, height)` (README line).
- **Seam** (`@yggdrasil/viewer-shell` `labelmaps.ts`): `ShownLabelmap.assetId` / `frame` mark a 2D mask; `LabelmapLayer.opacity` (0–1, the reader's own masks; others' at 0.8 of it).
- **Cornerstone** (`LabelmapOverlay.tsx`): drawing is one pure function, `maskPixels(w, h, at, masks, opacity)` (`DrawnMask` with an affine `toIndex`), shared by the volume views (which now skip 2D masks) and the new `ImageLabelmapOverlay`, mounted in `StackViewer` under the shapes: it draws the masks of the image on screen (asset and frame, `imageMasks`) when the decoded image's columns × rows are the mask's. `ViewImage.size` is new. Test hook `viewerHook(…).labelmapImage([column, row])` (`testHooks.ts`, `e2e/viewer.ts`).
- **Web** (`annotate/labelmaps.ts`): `PIXEL_SELECTOR`, `labelmapSelector(task)` (used by the task panel's slots and the background sync in `Workspace.tsx`); `LabelmapStore.workingFor(…, seriesId)` takes the series separately from the target, so 2D copies are pruned with their series and uploaded as derived assets of it (drafts, conflicts, retries: the volume path unchanged). `useWorkspaceLabelmaps` reads the open series' assets (`seriesAssetsQuery`, the viewer's query) for their pixel grids and adds `geometryOf(target)`, `opacity`/`setOpacity` (`localStorage` `ygg-mask-opacity`, default 0.55), `visible`/`setVisible` (the reader's own masks; arming the brush shows the mask again). The reader's own 2D masks and shown proposals on an image of the open series appear in the layer, `editable: false`.
- **Task field** (`LabelmapTaskField.tsx`, new prop `target`): on an image it says "Masks on single images are shown read-only: painting them is not available yet." (or that the image's size is unknown, or to open its series); proposals are listed at both levels (Show disabled until the target's geometry is known); the segments of the reader's mask (`labelmap-mask-segments`) and of a shown proposal (`labelmap-proposal-segments`) with colours; "Show my mask" (`labelmap-visible`) and "Mask opacity" in % (`labelmap-opacity`, both under `labelmap-display`); proposal rows carry `data-proposal`. Review mode's "Show in the viewer" is enabled per target (`geometryOf`). The panel no longer lists a 2D mask draft of the image on screen as unsaved (the store restores it).
- **Guides:** an asset-level labelmap task gets one step on `labelmap-task` ("Masks of this task lie on one image each…"); the brush keys go to the first series-level labelmap task only.
- **E2E helpers** (`e2e/fresh.ts`): `propose(…, target)` (an asset target), `annotate(…, assets)`, `uploadAsset(…, meta with image size, role "derived")`.

**Verification** (this session)

- Vitest: `packages/cornerstone/tests/labelmap.test.ts` (2D grid from metadata; a 7 × 5 mask round-trips through write and read with the image's pixel grid, header dims `[3, 7, 5, 1]` and srows `diag(−1, −1, 1)`, a generic §4 reader agrees; masks on 5 × 7, 7 × 6, `K = 2` or millimetre spacing are refused with `geometry`), `labelmapOverlay.test.tsx` (each canvas pixel shows the image pixel it falls on at the layer's alpha; only on its asset, frame and grid), `apps/web/src/annotate/labelmaps.test.ts` (asset-level slots carry the pixel selector; a saved 2D mask loads on the grid and is pruned with its series; a turned grid is refused; a 2D stroke is kept as a device draft, restored by a new store, uploaded as a derived asset of the series and saved with the pixel selector and asset target, then the draft is deleted), `guides/generate.test.ts` (the 2D step, brush key kept for the volume task). SDK pytest `test_pixel_grid_masks`.
- E2E `e2e/labelmap-2d.spec.ts` (strict CSP, viewer hooks, no Blob/File/object URL, no console error): on a 64 × 32 PNG, a processor's 2D mask (written and signed through `dev-processor-result`) shown on request draws Lesion red over the red marker and Scar green over the blue one at alpha 112, nothing elsewhere, segments "Lesion", "Scar"; opacity 100 → 204, 0 → clear, 50 → 102; Show again clears it; another task's mask on a 32 × 64 grid says "The saved mask cannot be read (geometry)."; the reader's own saved 2D mask shows after a reload at alpha 128 with its segment, "Show my mask" hides and shows it; axe on the panel twice. `labelmap.spec.ts` (volumes) still passes.
- `make check`: green (pytest 1259 passed, 7 skipped; web 406, cornerstone 62, the rest unchanged).
- `make e2e` (`CI=1`, fresh servers): 118 passed, 2 skipped (opt-in perf and landing screenshot).

**Deviations and decisions**

- **The image's grid comes from its metadata** (`AssetMeta.dicom` columns/rows, `image` width/height), not from a viewer report as volumes do: it is known before the viewer decodes, and the overlay also checks it against the decoded image. An image whose metadata lacks its size cannot show masks (the field says so).
- **Painting stays on volumes** (WP-58): 2D masks are `editable: false`, the field offers no brush or "Start from this" on images, and the brush keys skip asset-level tasks.
- **Opacity** is a device preference like the brush, not per mask; others' masks stay a fifth less opaque, as before (default 0.55 gives WP-28's alphas 140 and 112).
- **Visibility:** proposals keep their Show toggle; the reader's own mask got "Show my mask". The WP's "toggling visibility" is tested on both.
- No seed data: the E2E writes its 2D masks through `FreshProject` (`propose` as a processor, `annotate` as the reader). Processor descriptors still take series inputs only (`inputs.level: "asset"` is invalid), so a real processor writes 2D masks only on series-level outputs mapped to asset tasks; nothing in the SDK's `job.add_labelmap` targets an asset yet.

**Follow-ups**

- WP-58: painting on the stack viewer (brush in pixels or millimetres, the overlay's pointer handling, "Start from this" on images, guide steps); `store.create`/`start` already take a series ID and any geometry.
- Multi-frame images: own slots use frame 0 (`PIXEL_SELECTOR`); proposals with a `frame` show on that frame. A per-frame task model is not designed.
- Export (WP-54g's worker): asset-level masks are exported without a grid check (`labelmap_geometry` returns None for non-series targets); it could check `Geometry.pixel` from the asset's metadata.
- The processor API/SDK has no asset-level output path (`job.add_labelmap` takes a series).

**Gotchas**

- Two proposals of one task by the same processor on the same target are refused (`annotation-exists`): the E2E uses a second task for the turned mask.
- The 2D layer draws a frame after a change; `labelmapImage` waits for one.
- `ShownLabelmap` entries without `assetId` are volume masks: code that adds 2D masks must set it, or volume views will try to draw them.
