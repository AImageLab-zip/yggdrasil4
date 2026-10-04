# WP-24 · Volume viewing: MPR, crosshairs, hanging protocols

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-23
- **Spec:** §5 (volumetric radiology, Viewer Shell hanging protocols), §12 (synchronized MPR with crosshairs, window/level presets); `specs/geometry/volume-v1.md`

## Goal

Three-plane viewing for CT and MRI, and multi-sequence layouts.

## Inputs from earlier WPs

- WP-12: DICOM volumes from shuffled instances and NIfTI (sform and qform) rendered correctly in MPR; left-handed NIfTI frames pass through unchanged; `nifti-reader-js` prefers a qform whose code exceeds the sform's, which differs from `volume-v1.md` §4, so apply the spec's precedence yourself.
- WP-19: asset metadata carries the DICOM sort fields, so a volume can be laid out before every instance is fetched.
- Descriptors list `layouts` and `hangingProtocols`; manifest entries name a default `layout` and `hangingProtocol` (WP-13, G1).
- WP-23: `packages/cornerstone` (engine, `ygg:` loader with `registerSource`/`releaseAsset`, `stackImages`, `edgeLabels`, presets, test hooks, `e2e/viewer.ts`); the volume plugin's `stack` viewer is the fallback for `mpr` until this WP. The spike's NIfTI worker and NIfTI/MPR test steps were deleted from the tree; take them from commit `c0ace70` (`apps/web/spike/`, `apps/web/e2e/cs3d-spike.spec.ts`).

## Scope

- **Volume loading:** DICOM series become a volume using the `specs` geometry; NIfTI and NRRD through the worker parser, per `volume-v1.md`.
- **MPR:** axial, sagittal and coronal views with synchronized crosshairs and window/level sync.
- **Hanging protocols:** an API in `packages/viewer-shell` for layout grids and series-assignment rules (by manifest sequence), and the volume plugin's protocols, for example a 2×2 grid of T1, T1c, T2 and FLAIR with linked navigation, chosen by the manifest entry.
- **Optional:** a 3D volume-rendering preset, if it is cheap with the installed Cornerstone version.

## Out of scope

Annotation tools (WP-27, WP-28).

## Acceptance

- Orientation phantom tests show correct L/R, A/P and S/I markers for both DICOM and NIfTI.
- E2E tests for crosshair sync and a hanging protocol.
- `make check` and `make e2e` are green.

## Handoff notes

_To be written by the session that executes this WP._
