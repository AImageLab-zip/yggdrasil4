# WP-60 · Proposals and 3D shapes in annotate mode; viewer ↔ panel link

- **Status:** todo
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

*Written by the session that executes this WP.*
