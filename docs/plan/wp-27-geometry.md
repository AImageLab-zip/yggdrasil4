# WP-27 · Geometry annotations

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-24, WP-26
- **Spec:** §6 (2D/3D geometry, selectors), §12 (precision tools, undo); `docs/architecture.md` §14

## Goal

Point/landmark, box and polygon annotations, drawn with Cornerstone tools and stored in the envelope format.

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

_To be written by the session that executes this WP._
