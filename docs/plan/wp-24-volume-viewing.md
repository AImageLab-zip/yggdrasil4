# WP-24 · Volume viewing: MPR, crosshairs, hanging protocols

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-23
- **Spec:** §5 (volumetric radiology), §12 (synchronized MPR with crosshairs, window/level presets)

## Goal

Three-plane viewing for CT and MRI, and multi-sequence layouts.

## Scope

- **Volume loading:** DICOM series become a volume using the `specs` geometry. NIfTI uses the WP-12 approach.
- **MPR:** axial, sagittal and coronal views with synchronized crosshairs and window/level sync.
- **Hanging protocols:** multi-sequence layouts (for example a 2×2 grid of T1, T1c, T2 and FLAIR with linked navigation), driven by the manifest's default layout.
- **Optional:** a 3D volume-rendering preset, if it is cheap with the installed Cornerstone version.

## Out of scope

Annotation tools (WP-27, WP-28).

## Acceptance

- Orientation phantom tests show correct L/R, A/P and S/I markers for both DICOM and NIfTI.
- E2E tests for crosshair sync and the hanging protocol.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
