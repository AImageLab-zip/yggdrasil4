# WP-27 · Geometry annotations

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-24, WP-26
- **Spec:** §6 (2D/3D geometry, selectors), §12 (precision tools, undo); `docs/architecture.md` §14

## Goal

Point/landmark, box and polygon annotations, drawn with Cornerstone tools and stored in the envelope format.

## Inputs from earlier WPs

- Contracts (WP-01): `annotation/selectors-v1` (`pixel` with frame index, `voxel`, `patient-LPS` with frame of reference; GeoJSON-style Point, Polygon and an explicit Box); integer pixel and voxel coordinates are centres (`volume-v1.md` §1); payload rules 2–3 (geometry matches the type, closed and planar polygons, `min ≤ max`).
- WP-13 registered the three types; this WP adds their input tools and overlays. WP-26 provides the panel, autosave and review.

## Scope

- **Tool wiring:** point (probe), box (rectangle ROI) and polygon (planar freehand/closed polyline) tools, bound to the task's labels and colours.
- **Selectors:**
  - `pixel` with frame index for 2D images;
  - `patient-LPS` with the frame of reference for volume series, including points placed in MPR views.
- **Conversion** between the Cornerstone annotation state and the envelope body and selector, both ways.
- **Overlays:** saved annotations (the user's own and, where permitted, other readers') are rendered as overlays.
- **Editing:** edit, move and delete with undo; keyboard shortcuts for every tool.

## Out of scope

Lines, angles, ellipses, freehand and 3D boxes (Phase 2), and labelmaps (WP-28).

## Acceptance

- Round-trip tests: draw → save → reload gives identical geometry within a tolerance, for both 2D and volume cases.
- E2E tests for drawing, editing and undo.
- `make check` is green.

## Handoff notes

**What exists**

- **API** (`apps/api`, migration `0007`): a reader may keep several live annotations of a geometry task (`ygg.geometry.*`) on one target, one per shape. `tasks.several(type)`; `models.SINGLE_PREDICATE` narrows the two one-per-reader partial unique indexes; `service.check_reader_free` skips shapes; `progress` counts distinct readers (`READER`) for `completed`, and the queue counts distinct users for `readers`. Test: `test_several_shapes_per_reader`.
- **Contracts in code:** `AnnotationTypePlugin.shape` (`ShapeTool`: `geometry`, `labels(config)` with colours, `body(label)`, `label(body)`; `ShapeLabel`) replaces the draft `OverlayRenderer`/`OverlayItem`. The three geometry types declare it and gain `input: LabelInput` (a radio list of labels with swatches, used read-only by review and `FieldRenderer`).
- **`@yggdrasil/viewer-shell`:** `shapes.ts` (`ShapeLayer`, `Shape`, `DrawingTool`, `ShapeLayerContext`, `useShapeLayer`, `geometryOf`); `WorkspaceShell` takes an optional `undo` (a page-owned `UndoStack`); the cheat sheet's list is a focusable, labelled `section` (it scrolls now that drawing adds shortcuts; axe's `scrollable-region-focusable`).
- **`packages/cornerstone`:**
  - `shapes.ts` (pure): `viewShape(selector, plane, pixels)` → outline rings, handles, `moveHandle`, `translate`; `drawPoint`, `drawBox`, `drawPolygon` for a `DrawSpace` (`pixel` with a `PixelFrame` and frame, or `patient-LPS`); `boxesAligned`, `axisOf`, `pixelFrame(origin, direction, spacing)`, `stackHalfSpacing(assets)`. Unit tests `tests/shapes.test.ts` (10): round trips through JSON for points, boxes and polygons in both spaces, multi-frame, visibility per plane, cross-sections, edits, box alignment.
  - `ShapeOverlay.tsx`: `ShapeOverlay` (one per view: the SVG layer, drawing, dragging), `ShapeKeys` (Enter, Escape, Delete, Backspace for the viewer holding the keys), `Drafts`, `ShapeView`, `ViewportLike`, `seriesShapes`. `StackViewer` (view `stack`) and `VolumeViewer` (views `axial`, `sagittal`, `coronal`, `plane`) mount them; the stack viewer publishes its current image (`onImage`) and shows the image the workspace asks for (`image`).
  - `testHooks.ts`: the stack hook's `clientPointOfImage([column, row])`.
- **`apps/web`:**
  - `annotate/session.ts`: shape slots (`SlotInfo.shape` = the annotation's first ID; key `shapeKey(task, target, id)`, `keyOfSlot`), `add(info, payload)`, slots dropped once their deletion reaches the server (or at once when never saved); `Backend.fetchMine(info, id)`.
  - `annotate/api.ts`: `OpenedAnnotation.payload`, writes take the whole `payload`, `fetchAnnotation(projectId, id)`. `backend.ts`: shape slots' values are payloads (`serverAnnotation(opened, shape)`).
  - `annotate/tasks.ts`: `slotsOf(…, isShape)` leaves geometry tasks out; `shapeSlotsOf` (a slot per shape on the server or drafted on the device), `newShapeInfo`, `ShapeRef`, `IsShape`.
  - `annotate/shapes.ts`: `useWorkspaceShapes` (the `ShapeLayer` from the session and the patient's annotations, the armed tool, selection, undo with handles that follow a shape through redraws), `shapeTasks`, `selectorOf`, `labelOf`. `ShapeTaskField.tsx` (labels as a toggle group that arms the tool, the reader's shapes with status, select, delete, conflict choice). `status.ts` now holds `statusMessages`/`statusTones`.
  - `TaskPanel.tsx`: shape slots loaded with the others; tool keys; digits pick labels of the armed or focused geometry task; the tool is put down when its task leaves the screen. `AnnotateSection.tsx`: geometry tasks render `ShapeTaskField`, count as answered with one shape, and their shapes are saved, shown in the save state and submitted with the section.
  - `pages/Workspace.tsx`: owns the undo stack and the `ShapeLayerContext`; `undoScope` is the item alone; the viewer's image becomes `?asset=` (replace, 250 ms debounce) for series with asset-level tasks.
- **Seed:** `scripts/seed/manifest.json` adds `landmarks` (points: Lesion centre, Spine) and `lesion-box` (box: Lesion) on CT series, and `lesion-outline` (polygon: Lesion, Healthy skin) on photo images; none required, so the queue is unchanged. Existing databases get the new version with `make seed`.
- **Guide anchors:** `shape-overlay` (`data-view`), `shape` (`data-key`, `data-task`, `data-geometry`, `data-label`, `data-points`, `data-selected`, and `data-selector` while the viewer test hooks are on), `shape-handle`, `shape-cannot-draw`, `shape-labels`, `shape-label-<label id>`, `shape-list`, `shape-item`, `shape-select`, `shape-delete`.
- **Shortcuts:** group "Drawing": `tasks.tool-point` P, `tasks.tool-box` O, `tasks.tool-polygon` G (panel); `shapes.finish` Enter, `shapes.cancel` Escape, `shapes.delete` Delete, `shapes.back` Backspace (viewer). Digits: `tasks.option-N` labels "Label N of …" while a geometry task is active.

**Verification**

- `make check` green: Vitest web 136 (new: `ShapeTaskField.test.tsx` 2, session shape tests 4), cornerstone 37 (10 new), geometry 8 (2 new), viewer-shell 27, every other suite unchanged; pytest 660 (1 new). `make gen`: no drift. Migration `0007` applied to the dev database; `test_migrations.py` (one head, `alembic check`) passes.
- **E2E** (`e2e/projects.spec.ts`, last test, real seed data): on the CT in MPR, Ada answers the finding with `1`, arms "Lesion centre" and clicks the axial view (patient-LPS point within 1.5 mm of the clicked LPS position), presses O and drags a box (flat on the slice: `min[2] = max[2]`, corners within 1.5 mm), undoes and redoes it, puts the tool down with Escape, drags the point and undoes the move (selector back exactly), selects the box in the panel, deletes it with Delete and undoes that; after "All changes saved." a reload (keys unlocked again) shows the same selectors (deep equality) drawn within 1 px of where they were clicked; Submit marks the finding and both shapes "Submitted". On the photo, G arms the polygon tool; four clicks and Enter give a closed pixel polygon within 0.75 px of the pixels clicked, identical after a reload and drawn at the same place. axe passes on each state; no plaintext Blob, File or object URL. The WP-26 test clears the geometry tasks too.
- Whole suite (`CI=1 pnpm exec playwright test --retries 0`, fresh servers): 40/40. A first run failed only the WP-20 cheat-sheet axe check (the longer list scrolled in an unfocusable box), fixed in `CheatSheet.tsx`.

**Decisions and deviations**

- **Several annotations per reader for geometry tasks** (architecture §7, §15 deviation 9): the v1 bodies hold one label and selectors one geometry, so each shape is an annotation; the server's one-per-reader rule now covers the other types only, and completion counts readers.
- **Our own SVG layer instead of Cornerstone's annotation tools** (the WP's goal named them; architecture §11 "Shapes" gives the reasons: frame-of-reference-global state that would leak shapes across the sequences of a study, statistics on every change, contours tied to segmentations). Their role (draw, handles, move) is reimplemented in `ShapeOverlay.tsx` (about 600 lines) over the pure `shapes.ts`, with exact selector ↔ screen conversion through the viewport.
- **Selectors:** patient-LPS (`frameOfReference: "series"`) for series-level shapes wherever world space is the patient's, pixel otherwise (asset level, or one-image series without coordinates); `voxel` is neither drawn nor shown. Boxes are refused in views turned off the selector space's axes rather than stored as a bounding box that would not round-trip.
- **Undo scope is the open item** (was item and image), because the panel's image now follows the viewer: commands address annotations by key and stay valid across images.
- **Escape order:** cancel the shape in progress, then put the tool down, then deselect.

**Follow-ups**

- **Region-level tasks** (WP-26 follow-up, still open): show a selected shape's region tasks in its section (`target: {kind: "annotation", id}`); their first save must wait for the shape's create to reach the server. Natural home: WP-28 (labelmaps also take region tasks) or WP-31.
- **Processor outputs (WP-29b–31):** shapes in `voxel` space or 3D boxes spanning slices are not drawn (`viewShape` returns nothing for `voxel`); editing a proposal should create the reader's annotation with `derivedFrom`.
- **Touch and stylus:** drawing uses pointer events, but Cornerstone's touch listeners still see touches, so on tablets a drag may also pan or window; untested (spec §12 wants points and boxes on phones).
- **Viewer ↔ panel image link** is implemented but not covered by E2E: the seed has no multi-image series with asset-level tasks.
- **Polygons with holes** display and edit (handles on every ring), but drawing makes outer rings only. Relabelling a shape (the `LabelInput` exists) is not offered in the panel.
- **WP-34:** the anchors and shortcuts above are stable for tours ("Pick Lesion centre, then click the image (P)").

**Gotchas**

- With a tool armed, the overlay's capture-phase `pointerdown` on the viewport element calls `preventDefault`, which is what keeps Cornerstone's `mousedown` tools (crosshairs, window/level) out; `dblclick` still fires and closes polygons.
- A shape slot's key keeps the annotation's first ID even when a conflict re-creates it under a new one (`SlotState.id`); undo commands hold `{ key }` handles that `redraw` updates, since a deleted annotation's ID can never be reused.
- `data-selector` (plaintext) is written only when `globalThis.__yggViewers` exists (the E2E init script).
- Stack frames count from 1 (`StackImage.frame`), selector frames from 0.
- E2E specs that sign seeded accounts in must stay in `projects.spec.ts` (serial); tests that draw clear `SHAPE_TASKS` before and after, or the WP-26 review count changes.
