# WP-28 · Labelmap segmentation

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-24, WP-26
- **Spec:** §6 (segmentation, dense data as assets, lifecycle), §12 (brush in mm, threshold brush, slice interpolation); `docs/architecture.md` §11

## Goal

Multi-label segmentation of volumes. Labelmaps are stored as encrypted NIfTI assets aligned to the series geometry, and processor proposals can be reviewed.

## Scope

- **Tools:** Cornerstone segmentation with a brush (size shown and set in millimetres), an eraser, a threshold-limited brush and slice interpolation. Region growing and stylus pressure are optional extras.
- **Segments** are the task's labels, with their colours.
- **Saving:** the labelmap is serialized as NIfTI (`nifti+gzip`) aligned with the `specs` volume geometry, encrypted as an asset, and referenced from the annotation body.
- **Loading:** existing labelmaps, including processor proposals.
- **Proposals:** accept, edit (a new revision with `derivedFrom`) or reject.
- **Performance target:** 512×512×300 volumes.

## Out of scope

Contour sets, surface meshes and STAPLE consensus (Phase 2).

## Acceptance

- An alignment test proves labelmap voxels map exactly onto the DICOM geometry.
- E2E: paint, save and reload.
- The acceptance flow works on a fixture proposal.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
