# WP-67 · Multi-volume series and 4D NIfTI

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: viewer and formats)
- **Depends on:** WP-66
- **Spec:** §5, §12 (hanging protocols); `specs/geometry/volume-v1.md`; `docs/architecture.md` §11

## Goal

Series that hold several volumes (MR echoes, cardiac or perfusion phases, diffusion directions) and 4D NIfTI files are viewed one volume at a time with a selector, instead of as a flat stack or only their first volume.

## Inputs from earlier WPs

- WP-24: multi-volume series (echoes, phases) show as stacks; 4D NIfTI shows only its first volume.
- WP-66: multi-frame DICOM volumes with per-frame geometry.
- Labelmaps and processors address one volume through the series' canonical geometry (`volume-v1.md`).

## Scope

- Split a series into volumes by the attributes that distinguish them (Echo Number, Temporal Position, Diffusion b-value and direction, or the 4th NIfTI dimension), recorded in the series metadata (additive).
- A volume selector in the viewer (keyboard accessible), kept in the URL; hanging protocols can name a volume.
- Decide and record how a labelmap or processor job on such a series names its volume (a selector field or the first volume only), with the contract change if any.

## Out of scope

Time-series analysis tools.

## Acceptance

- Vitest: splitting a synthetic dual-echo MR series and a 4D NIfTI gives the expected volumes.
- E2E: open each volume of a dual-echo series and of a 4D NIfTI; the selector is reachable by keyboard; reload keeps the selected volume.
- `make check` and `make e2e` are green.

## Handoff notes

*Written by the session that executes this WP.*
