# WP-66 · Multi-frame DICOM volumes

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: viewer and formats)
- **Depends on:** WP-63
- **Spec:** §5 (volume modality), §12; `specs/data/entity-meta-v1`; `specs/geometry/volume-v1.md`; `docs/architecture.md` §11

## Goal

Enhanced and other multi-frame DICOM (CT, MR, PT) open as volumes with MPR, like single-frame series.

## Inputs from earlier WPs

- WP-24: enhanced or multi-frame DICOM is not shown as a volume because `AssetMeta` lacks per-frame positions; such series show as stacks.
- WP-63: the SDK and the series geometry handle multi-frame DICOM (Per-frame Functional Groups).
- WP-23: decoding paths for multi-frame DICOM were never tested (covered for decoding by WP-69).

## Scope

- Record per-frame position and orientation (from the Per-frame and Shared Functional Groups) in the asset's metadata (`entity-meta-v1` asset variant: an additive field; changelog), computed at ingest.
- The volume loader builds the volume from the frames of one or more multi-frame instances; hanging protocols treat it like any other volume.
- Labelmaps and shapes on such volumes use the same geometry (`volume-v1.md`).

## Out of scope

Multiple volumes in one series (echoes, phases) and 4D NIfTI (WP-67).

## Acceptance

- Vitest: per-frame geometry from an Enhanced CT fixture (synthetic, generated) matches the single-frame equivalent.
- E2E: upload an Enhanced CT, open it in MPR with crosshairs, paint a labelmap on it, reload.
- Contracts tests in both languages pass if the schema changed; `make check` and `make e2e` are green.

## Handoff notes

*Written by the session that executes this WP.*
