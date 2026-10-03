# WP-28 · Labelmap segmentation

- **Status:** todo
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

_To be written by the session that executes this WP._
