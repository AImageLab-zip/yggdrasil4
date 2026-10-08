# WP-60 · Proposals and 3D shapes in annotate mode; viewer ↔ panel link

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-59
- **Spec:** §6 (selectors, proposals), §10, §12; `specs/annotation/selectors-v1.schema.json`; `specs/geometry/volume-v1.md`

## Goal

Annotators see processor geometry while annotating, shapes in voxel space and 3D boxes are drawn where they belong, and the panel follows the image shown in the viewer.

## Inputs from earlier WPs

- WP-27, WP-31: processor geometry proposals appear only in review mode, not in annotate mode; `voxel`-space shapes and 3D boxes spanning slices are never drawn.
- WP-26, WP-27: the image of asset-level tasks is chosen in the panel and does not follow the viewer's current image; the viewer ↔ panel link (the viewer publishing its current asset, or `?asset=` moving the viewer) has no E2E coverage.
- WP-49: processor outputs are signed and verified before display.

## Scope

- Proposals (verified) of geometry tasks are drawn in annotate mode as dashed overlays, with "Use this answer" from the panel.
- Shapes with `voxel` selectors are drawn on every slice and view they intersect (MPR included); a 3D box shows its outline on each slice it spans.
- The viewer publishes its current image; asset-level tasks follow it, and choosing an image in the panel moves the viewer (`?asset=`).

## Out of scope

New shape types (Phase 2).

## Acceptance

- Vitest: projecting a voxel-space box and polygon onto axial, sagittal and coronal slices gives the expected outlines.
- E2E: a processor's box proposal is visible in annotate mode and can be taken over; a 3D box from the seed or a processor shows on each spanned slice.
- E2E: on a multi-image series, scrolling the viewer changes the panel's asset-level task to that image, and picking an image in the panel moves the viewer.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **Geometry** (`packages/cornerstone/src/shapes.ts`, pure): `viewShape(selector, plane, pixels, volume)` draws `voxel` selectors through the series' canonical geometry. Patient-LPS and voxel shapes share one implementation over an affine `Space3` (`lpsSpace`, `voxelSpace`): points within half a slice, polygons in their own plane, boxes on every slice they span (`boxShape`: a rectangle where one box axis runs along the view's normal, handles and edits in the space's own coordinates, `min ≤ max` kept; `boxSection`: the convex cross-section otherwise, `ViewShape.fixed`, no handles). Tests in `tests/shapes.test.ts` "voxel selectors (WP-60)" (6): a voxel box on the axial slices it spans (and half a slice past its ends, not further), on sagittal and coronal slices, edited in voxel space; a permuted (sagittal-acquisition) geometry; an oblique one (axial rectangle, sagittal cross-section); a voxel polygon in its plane only, moved in voxel space; a voxel point.
- **Overlay** (`ShapeOverlay.tsx`): `ShapeView.volume` (the volume viewer's geometry; `dicomVolume(assets)` for DICOM stacks); a `fixed` view of a shape is shown, not editable there. `data-proposal` on processors' shapes (`Shape.proposal` in `@yggdrasil/viewer-shell`).
- **Volume ↔ panel image** (`VolumeViewer.tsx`): for a DICOM volume, the acquisition view (normal along the geometry's k axis) publishes the slice's asset (`onImage`, on every camera change and once laid out), and turns to the slice of the image the workspace asks for (`ShapeLayer.image`). The stack viewer's link (WP-27) is unchanged.
- **Host** (`apps/web/src/annotate/shapes.ts`): processor proposals of geometry tasks are shapes in annotate mode too (not rejected, not taken over); `WorkspaceShapes.adopt(proposal)` (a new shape with the proposal's body and selector, `derivedFrom: [proposal]`, undo entry "Use the proposed {label}", selected) and `taken` (proposal IDs the reader's live shapes derive from). `AnnotationSession.add(info, payload, derivedFrom?)`; `ServerAnnotation.derivedFrom` (from the row's provenance) seeds a loaded slot's `derivedFrom`, so later revisions keep naming the proposal after a reload (form types too). Undoing a deletion of an adopted shape keeps its `derivedFrom`.
- **Panel**: geometry tasks list their proposals (`Proposals` with bodies, Accept/Reject for reviewers, "Use this answer"); `Proposals.taken` disables it and says "Taken over as one of your shapes." (`proposal-taken`).
- **E2E** `e2e/proposals-3d.spec.ts` (fresh project, the orientation phantom, a registered `detector` processor, a series of three PNGs): (1) a voxel box proposal (k 14…18) is drawn dashed on the axial slices z = −10…10 mm and not at ±15, its corners where they belong in the axial and coronal views; listed with "Use this answer"; axe; taken over: the reader's selected box with the same voxel selector replaces it, saved with `derivedFrom = [proposal]`; after a reload still taken over. (2) On the CT with an asset-level task: moving the axial slice changes `?asset=`, back to the same image on the same slice; picking "Image 1 of 32" in the panel turns the axial view to a slice, and the slices map to the same images both ways. (3) Pictures: the stack opens on the middle one and the panel shows it ("Image 2 of 3"), the wheel moves on and the panel follows, picking "Image 1 of 3" shows it; axe. `viewerHook(…).index()` added to `e2e/viewer.ts`.

**Deviations**

- Polygons are still drawn only in their own plane (no line where a crossing plane cuts them): "every slice and view they intersect" is met for boxes and points; a polygon's crossing would be a segment with nothing to edit, and drawing it would change what the other MPR views show for every existing polygon.
- Taken-over proposals are no longer drawn in annotate mode (the reader's copy lies on them); review mode draws them as before.
- The viewer ↔ panel link already existed for stacks (WP-27); this WP adds it for DICOM volumes and the E2E coverage. NIfTI and NRRD volumes are one asset, so they have no per-slice image.

**Verification**

- `make check`: green (Vitest: cornerstone 86 (6 new), web 409 (1 new: a proposal taken over as a shape is named in every revision, after a reload too), every other suite unchanged; pytest 1259 passed, 7 skipped).
- `make e2e` (`CI=1`, fresh servers): 128 passed, 2 skipped (the opt-in perf and landing-screenshot specs), including the three `proposals-3d.spec.ts` tests.

**Follow-ups**

- A proposal cannot be shown on request (jump to its slice) from the panel; the reader scrolls to it.
- A voxel shape is not drawn on series without a canonical geometry (pictures, DICOM stacks that are not one volume), nor is a polygon's cross-section.
- Shapes the reader draws are still patient-LPS; only adopted proposals are voxel.

**Gotchas**

- In MPR, a crosshair click near a reference line drags the line instead of moving the centre: `proposals-3d.spec.ts` steps the axial plane with the arrow keys over it instead (one slice a press).
- The volume viewer publishes its slice for every series; the workspace ignores it unless the series has asset-level tasks (`followsViewer`).
