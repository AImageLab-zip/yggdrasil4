# WP-57 · 2D labelmaps I: selector, storage and display

- **Status:** todo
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

*Written by the session that executes this WP.*
