# WP-58 · 2D labelmaps II: painting on the stack viewer

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-57
- **Spec:** §6, §12 (precision tools: brush size in millimetres); `docs/architecture.md` §11

## Goal

Annotators paint 2D masks with the same tools and autosave guarantees as volume masks.

## Inputs from earlier WPs

- WP-57: 2D masks stored, loaded and displayed on the stack viewer.
- WP-28: volume tools (brush with size in millimetres, eraser, threshold-limited brush, slice interpolation) in `packages/cornerstone/src/LabelmapOverlay.tsx` and `apps/web/src/annotate/labelmaps.ts`.
- WP-51: stroke-level device drafts, `pointercancel` handling, conflict and blocked-save fixes.

## Scope

- Brush, eraser and threshold brush on the stack viewer for 2D masks (millimetre sizes from the pixel spacing; pixels when there is none, labelled as such).
- Undo and redo per image; "Start from this" for a proposal's mask.
- Autosave per stroke (device draft, then server) using WP-51's path; Submit flushes.

## Out of scope

Touch, stylus pressure and region growing (WP-61).

## Acceptance

- E2E (`labelmap-2d.spec.ts`): paint and erase on a 2D image, reload: the mask is there; the WP-51 autosave matrix passes for a 2D stroke (tab close, crash, Lock, offline).
- E2E: start from a proposal's 2D mask, edit it, submit.
- `make check`, `make e2e` and the a11y sweep are green.

## Handoff notes

**What exists**

- **Cornerstone** (`packages/cornerstone/src/LabelmapOverlay.tsx`): the brush is one hook, `useBrush(view, brush, cursor)`, shared by the volume overlay and the stack's `ImageLabelmapOverlay` (pointer capture of the primary button, strokes with discs a quarter diameter apart, `pointercancel` commits, the `labelmap-brush` cursor). Volume discs are `volumeDab` (unchanged behaviour); 2D discs are `imageDab(image, edit, centre, tool, sample)` (exported, unit-tested): every pixel whose centre lies within the radius in world units (millimetres with a pixel spacing, pixels without: Cornerstone's world unit is then one pixel), plus the pixel under the centre. `ImageLabelmapOverlay` paints only the armed, editable mask whose image is on screen and on its grid (`imageMasks`), and otherwise leaves the pointer to the viewer. `StackViewer` passes a `PixelSampler` (`pixelValue`: the rescaled modality value of a grey image, Rec. 601 luma of a colour one) for the threshold brush. `assetPixelSpacing(meta)` in `@yggdrasil/cornerstone/labelmap`.
- **Web** (`annotate/labelmaps.ts`): `useWorkspaceLabelmaps` takes `image` (the panel's image; the series' only image otherwise). The reader's 2D mask of that image is `editable`; the armed task's slot is the one on the open series or on that image (`paintedOn`); its empty copy is created on its pixel grid; `start` (Start from this) works on images; `interpolate` refuses 2D masks; new `millimetres(target)`. `LabelmapTaskField`: the brush, mode, size (`px` with "This image has no pixel spacing, so the brush diameter is in pixels.", `labelmap-size-pixels`) and threshold on images; no Interpolate there; "Start from this" on images. `TaskPanel`: label digits and B/T/E reach asset-level labelmap tasks; I only volume tasks.
- **Undo per image** (`@yggdrasil/viewer-shell` `UndoStack.use(scope)`): one history per scope, kept until `clear()`. `Workspace.tsx` switches it to the panel's image on series with asset-level tasks (`followsViewer`); the shell still clears everything when the item changes.
- **Guides:** an asset-level labelmap task gets the label steps ("Segment {label} with the brush (B) on the image shown: each image has its own mask."), the modes and the size ("… or in pixels on images without a pixel spacing …"), no interpolation step; the brush key goes to the first labelmap task on screen, whatever its level.
- `docs/architecture.md` §11 (2D masks, Scope) updated.

**Verification** (this session)

- Vitest: `packages/cornerstone/tests/labelmapOverlay.test.tsx` (2D: the smallest brush paints the pixel under the pointer and records a stroke; 3 px paints the 3 × 3 block over another label; 1 mm on 0.5 mm pixels paints the pixel and its four neighbours; a stroke paints along its path; the eraser clears; threshold keeps to the range; a mask of another image leaves the pointer to the viewer), `packages/viewer-shell/tests/shortcuts.test.ts` (one history per scope until cleared), `apps/web/src/annotate/labelmaps.test.ts` (start an image's mask from a proposal: values mapped, saved with the pixel selector, asset target and `derivedFrom`), `guides/generate.test.ts` (the 2D steps).
- E2E `e2e/labelmap-2d.spec.ts` (PNG 64 × 32, strict CSP, no Blob/File/object URL, no console error): the WP-57 test (now: the brush is offered on the image); **paint** (1 px, then a 3 px stroke), **threshold** (120–140 paints the grey background next to the red marker, not the marker), **erase**, **undo and redo** (mod+Z, mod+Shift+Z), "Mask saved.", **reload**: the mask is drawn again and the server's mask (read back as a processor would) holds exactly those pixels with the pixel selector on the asset target; **Start from this** on the outline proposal, erase a pixel of it and paint one outside, **Submit** of the image's section: both tasks "Submitted", the server's outline mask is `submitted`, `derivedFrom` the proposal and holds the edits; axe clean. **Autosave matrix for a 2D stroke** (serial, one project): (a) close without `beforeunload`, (b) `Page.crash`, (c) offline + reload (uploads held back in (a)–(c)), (d) Lock: the stroke is back on screen and on the server each time. 7 passed.
- `make check`: green (pytest 1259 passed, 7 skipped; web 407; cornerstone 66; viewer-shell 32).
- `make e2e` (`CI=1`, fresh servers): 123 passed, 2 skipped (opt-in perf and landing screenshot), the a11y sweep (`a11y-routes.spec.ts`) included.

**Deviations and decisions**

- The brush paints in world units on the stack too, so its size is millimetres exactly where the viewer's scale bar is (Cornerstone's pixel spacing), and pixels on pictures; the panel's unit comes from the asset's DICOM Pixel Spacing. A DICOM image with only Imager Pixel Spacing may show `px` in the panel while Cornerstone measures it in millimetres (not seen in our data; noted).
- The 2D threshold brush on colour pictures compares the luma (Rec. 601) with the range; grey images their rescaled stored value.
- "Undo and redo per image" is one history per image, kept while the item is open (not cleared when scrolling), for every change made on that image (shapes included) on series with asset-level tasks.
- The WP's autosave matrix names four cases (tab close, crash, Lock, offline); sign-out, an ended session and a second tab's Lock share the code path and stay covered by `autosave-labelmap.spec.ts` for volumes.

**Follow-ups**

- Multi-frame images: the own slot is frame 0 (`PIXEL_SELECTOR`), so a 2D mask paints only on frame 0 of a multi-frame image (the overlay checks the frame). A per-frame task model is still not designed.
- WP-61 (touch, stylus pressure, region growing) can extend `useBrush` and `imageDab`.

**Gotchas**

- The task panel follows the viewer's image 250 ms after scrolling stops; until then the armed slot is the previous image's, so the overlay refuses to paint (its image is not on screen) rather than paint the wrong mask.
- Labels and modes are radios (`aria-checked`), not toggle buttons (`aria-pressed`), in E2E helpers.
