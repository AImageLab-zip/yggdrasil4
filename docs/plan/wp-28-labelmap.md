# WP-28 · Labelmap segmentation

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-21, WP-24, WP-26
- **Spec:** §6 (segmentation, dense data as assets, lifecycle), §12 (brush in mm, threshold brush, slice interpolation); `docs/architecture.md` §8, §11

## Goal

Multi-label segmentation of volumes. Labelmaps are stored as encrypted NIfTI assets aligned to the series geometry, and processor proposals can be reviewed.

## Inputs from earlier WPs

- Contracts (WP-01): the labelmap body is `{ mask: { asset, encoding: "nifti+gzip" }, segments: [{ value, label }] }`; the selector is `voxel` without geometry (or `pixel` for 2D); labelmaps align to `volume-v1.md`, which also defines the NIfTI header to write (§6).
- Derived assets (WP-25, `docs/architecture.md` §8): the mask is a derived asset filed under the target series. WP-21's upload client does slot → PUT → complete.
- WP-24: volumes and MPR. WP-26: panel, autosave, review. A processor proposal arrives as a `proposal` revision with a sealed key (WP-29b, WP-31).

## Scope

- **Tools:** Cornerstone segmentation with a brush (size shown and set in millimetres), an eraser, a threshold-limited brush and slice interpolation. Region growing and stylus pressure are optional extras.
- **Segments** are the task's labels, with their colours.
- **Saving:** the labelmap is serialized as NIfTI (`nifti+gzip`) aligned with the `specs` volume geometry, encrypted as a derived asset, and referenced from the annotation body.
- **Loading:** existing labelmaps, including processor proposals.
- **Proposals:** accept, edit (a new revision with `derivedFrom`) or reject.
- **Performance target:** 512×512×300 volumes.

## Out of scope

Contour sets, surface meshes and STAPLE consensus (Phase 2).

## Acceptance

- An alignment test proves labelmap voxels map exactly onto the DICOM geometry.
- E2E: paint, save and reload.
- The acceptance flow works on a fixture proposal (written through the API as a processor would).
- `make check` is green.

## Handoff notes

**What exists**

- **Contracts in code** (`packages/plugin-api`): `AnnotationTypePlugin.labelmap` (`LabelmapTool`: `labels(config)` with colours, `body(mask, segments)`, `mask(body)`, `segments(body)`; `LabelmapSegmentRef`) and `AnnotationTypePlugin.assets(body)` (the derived assets a body references, listed on revisions). `ygg.segmentation.labelmap@1` implements both and gains `input: SegmentsSummary` (read-only list of the labels a mask holds, for review and `FieldRenderer`).
- **`@yggdrasil/viewer-shell`** (`labelmaps.ts`, pure): `Labelmap` (geometry + `Uint8Array`/`Uint16Array` voxels, i fastest; `id`, `version`, `axis`, `subscribe`, `changed`, `values()`, `mapped(map)`, `Labelmap.empty`), `LabelmapEdit` → `LabelmapDiff` (undo steps), `applyDiff`, `interpolateSlices(labelmap, value, axis)` (shape-based: signed Euclidean distance maps of the two outlines, Felzenszwalb–Huttenlocher, blended per slice, fills background only), and the seam `LabelmapLayer`/`LabelmapLayerContext`/`useLabelmapLayer` (`ShownLabelmap`, `SegmentationTool`, `BrushMode`, `LabelmapSegment`). Tests `tests/labelmaps.test.ts`.
- **`packages/cornerstone`:**
  - `labelmapFile.ts`, exported as **`@yggdrasil/cornerstone/labelmap`** (no Cornerstone import): `writeLabelmap` / `labelmapNifti` (volume-v1 §6 NIfTI-1, gzipped through `CompressionStream`), `readLabelmap(bytes, target?)` (§4 reader, `LabelmapFileError` codes `format`, `datatype`, `geometry`), `sameGeometry` (§6 tolerances), `quaternionOf`. Tests `tests/labelmap.test.ts` (the alignment test).
  - `LabelmapOverlay.tsx`: per volume view, a canvas drawing every shown mask voxel-exactly, the brush cursor (`labelmap-brush`, radius from the diameter in mm), and painting (brush, threshold, eraser) with the primary button; strokes go to `layer.stroke`.
  - `VolumeViewer.tsx` mounts the overlay in each plane view (under the shape layer), gives it a sampler of the Cornerstone volume for the threshold brush, and reports the canonical geometry (`layer.geometry`); a series shown as a stack reports `null`. `Volume.geometry` is new in `volumes.ts`.
  - `testHooks.ts`: `exposeLabelmapCanvas` and the volume hook's `labelmapSample(plane, world)`.
- **`apps/web/src/annotate/`:**
  - `labelmaps.ts`: `LabelmapStore` (read-only masks by asset with the §6 check; the reader's working copies by slot; saving 1.5 s after the last stroke: `writeLabelmap` → `sealAssetSource` → `uploadAssets` with `role: "derived"` → `session.change(key, body, {derivedFrom})`; retries; `start` copies a proposal; `prune`, `clear` on lock), `apiIo`, `labelmapTasks`, `valueOfLabel`, `VOXEL_SELECTOR`, `BRUSH_SIZES`, and `useWorkspaceLabelmaps` (the layer, the armed tool, brush settings, interpolation, which other masks are shown, undo entries).
  - `LabelmapTaskField.tsx`: labels (arm the brush), mode (Paint B, Threshold T, Erase E), diameter in mm (`[` `]`), threshold range, Interpolate (I), status and save state, conflict choice, and the task's processor proposals (Show, Start from this).
  - `session.ts`: `SlotInfo.selector` (payloads of whole-target types carry it), `SlotState.derivedFrom` (set by `change(key, value, {derivedFrom})`, kept for later revisions and in device drafts), `Backend.create/revise(…, derivedFrom)`. `backend.ts` adds the selector and the type's `assets` to writes; `api.ts` `WriteInput.assets` and `derivedFrom`. `tasks.ts` `slotsOf(…, selectorOf)`.
  - `AnnotateSection.tsx` renders labelmap tasks with the field, counts unsaved masks in the save state, and saves masks before submitting; `ReviewSection.tsx` has "Show in the viewer" for labelmap annotations; `TaskPanel.tsx` registers the keys and digits; `pages/Workspace.tsx` provides `LabelmapLayerContext` and keeps one tool armed at a time (brush or shape).
- **API:** `ygg-admin dev-processor-result <file>` (`admin.ProcessorResult`, `write_processor_result`): a processor's result written through `insert_processor_result` under the project lock and audited, as WP-29b's route will. Test `test_dev_processor_result`.
- **E2E helpers** (`e2e/fresh.ts`): `FreshProject.propose` (a sealed derived asset and a sealed payload, written with the dev command), `annotations(seriesId)` (rows with payloads opened), `readAsset(id)` (download and decrypt). `e2e/viewer.ts` `volumeHook().labelmapSample`.
- **Guide anchors:** `labelmap-task`, `labelmap-labels`, `labelmap-label-<label id>`, `labelmap-unavailable`, `labelmap-mode`, `labelmap-mode-brush|threshold|eraser`, `labelmap-size`, `labelmap-range`, `labelmap-from`, `labelmap-to`, `labelmap-interpolate`, `labelmap-note`, `labelmap-save-state`, `labelmap-proposals`, `labelmap-proposal`, `labelmap-proposal-show`, `labelmap-proposal-edit`, `labelmap-overlay` (`data-view`), `labelmap-brush`, `labelmap-segments`, `review-show-mask`.
- **Shortcuts** (group "Segmentation", panel): `tasks.brush-brush` B, `tasks.brush-threshold` T, `tasks.brush-eraser` E (arm the first labelmap task on screen in that mode; again puts the brush down), `tasks.interpolate` I, `tasks.brush-smaller` [, `tasks.brush-larger` ]; digits pick the armed labelmap task's labels.

**Verification**

- `make check` green: pytest 661 (1 new); Vitest web 139 (3 new), cornerstone 45 (8 new), viewer-shell 31 (4 new), annotation-segmentation 5 (1 new), every other suite unchanged. `make gen`: no drift.
- Whole E2E suite (`CI=1 pnpm exec playwright test --retries 0`, fresh servers): 41/41.
- **Alignment test** (`packages/cornerstone/tests/labelmap.test.ts`): masks painted on the canonical geometry of shuffled DICOM series acquired axially, coronally, sagittally and obliquely (30° about z, 20° about x) are written and read back by the generic NIfTI reader (§4, sform): each marked voxel's LPS position equals the DICOM pixel's (IPP plus column and row steps), the values and count match, `readLabelmap` returns the same voxels. The §6 header fields; the qform alone gives the same geometry, left-handed (LAS NIfTI phantom) included; uint16 round trip; refusals (origin off by 0.1 mm, other dimensions, swapped axes; 0.005 mm still accepted; int8; not NIfTI).
- Unit tests: `Labelmap`, diffs, undo/redo, `interpolateSlices` (discs of 5 and 10 mm radius 10 slices apart give 7.5 mm halfway, growing monotonically; other axes; other labels untouched); `LabelmapStore` (strokes saved as a derived NIfTI then as the slot's body with segments; a proposal started with values remapped and `derivedFrom` passed to the backend; a saved mask loaded as the working copy; a mask off the geometry refused); plugin `labelmap`/`assets`.
- **E2E** `e2e/labelmap.spec.ts` (real upload and ingest of the orientation phantom, strict CSP, no plaintext Blob/File/object URL, no console error): on the axial slice through the centre, the threshold brush (350–450 HU, 40 mm) clicked on the right marker colours the marker and not the body beside it; Ctrl+Z / Ctrl+Shift+Z undo and redo it; "Mask saved." and "All changes saved."; from Node, the reader's draft annotation lists its mask asset, segments `[{value 1, core}]`, and the decrypted NIfTI read by §4 holds exactly the 16 voxels of the marker on that slice, each at an LPS position where the phantom is 400. After a reload the mask shows at the marker again. A proposal (anterior marker, value 5 for `lung`) written as a processor would (sealed keys, `dev-processor-result`) is listed as "Processor threshold 1.0.0", shown in green on request, and "Start from this" saves the reader's own mask with `derivedFrom: [proposal]` and value 1 at the anterior marker only. Submit marks both tasks "Submitted"; in review mode the proposal is rejected, then accepted (server status `accepted`). axe on the painting panel, the shown proposal and review mode.
- Performance at 512×512×300 (Vitest on node, one sparse mask): listing values 86 ms, writing the gzipped NIfTI 147 ms (77 KB), reading it back 443 ms, interpolating a 40-slice gap 214 ms. Drawing a view costs one lookup per canvas pixel, whatever the volume size.

**Decisions and deviations**

- **Our own labelmap layer instead of Cornerstone's segmentation tools** (the WP named them): architecture §11 "Labelmaps" gives the reasons (Cornerstone's own labelmap volumes, colour tables and global undo history vs. the host's buffer on our geometry, serialized as is, with strokes on the workspace's undo stack). Brush, threshold brush, eraser and interpolation are ours (about 350 lines of overlay plus the pure model).
- **Slice interpolation is shape-based (signed distance maps)**, not Cornerstone's `labelmap-interpolation` package, which runs ITK in WebAssembly fetched at run time (the CSP has no `'wasm-unsafe-eval'`, and it would be a large dependency). It follows the index axis the reader last painted across and fills background only.
- **Saving is per mask, not per change:** each save is a new derived asset, so masks save 1.5 s after the strokes stop (and before submitting) rather than on the session's 3 s throttle; strokes not yet saved are lost if the tab closes (device drafts would mean keeping whole masks in IndexedDB).
- **Proposals:** "Start from this" is offered while the reader has no mask of the task; the reader's copy maps the proposal's values to the task's labels (values of unknown labels become background in the copy only). Accepting and rejecting stay in review mode, which now shows masks on request.
- **`ygg-admin dev-processor-result`** writes processor results until WP-29b's routes exist (the WP asked for a fixture "written through the API as a processor would"; there is no processor API yet). It needs server shell access, writes ciphertext only and is audited.
- **Eraser** clears every label under the brush; painting overwrites other labels.

**Follow-ups**

- **2D labelmaps** (asset level, `pixel` selector, stack viewer): the field says they are not supported yet.
- **Region-level tasks** (open since WP-26/27) were not taken up here: WP-31 or later.
- **Unsaved strokes after a tab closes:** consider sealing a working copy's diff (or the gzipped mask) into the device drafts.
- **Loading** parses masks on the main thread (gunzip and copy); a 512×512×300 mask takes about 0.4 s. A worker could take it if masks grow.
- **Region growing and stylus pressure** (optional extras) are not done. Touch: as for shapes, Cornerstone's touch listeners still see touches.
- **WP-29b:** replace `dev-processor-result` in fixtures with the real results route (the command can then go).
- **WP-34:** the anchors and keys above are stable for tours ("Segment the tumour core with the brush (B)").

**Gotchas**

- The planes start at the volume's centre, which can fall between two slices; tests put the plane on a slice (a crosshair click) before checking voxels.
- The overlay draws on the next animation frame after a change: tests poll (`maskAt` in the spec waits a frame).
- After a reload the workspace stays on screen, so tests unlock without waiting for the projects page (`unlockAgain`).
- `@yggdrasil/cornerstone/labelmap` must stay free of Cornerstone imports: the app imports it eagerly.
