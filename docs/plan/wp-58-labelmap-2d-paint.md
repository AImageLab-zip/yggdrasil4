# WP-58 · 2D labelmaps II: painting on the stack viewer

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-57
- **Spec:** §6, §12 (precision tools: brush size in millimetres); `docs/architecture.md` §11

## Goal

Annotators paint 2D masks with the same tools and autosave guarantees as volume masks.

## Inputs from earlier WPs

- WP-57: 2D masks stored, loaded and displayed on the stack viewer.
- WP-28: volume tools (brush with size in millimetres, eraser, threshold-limited brush, slice interpolation) in `packages/cornerstone/src/LabelmapOverlay.tsx` and `apps/web/src/annotate/labelmaps.ts`.
- WP-51: stroke-level device drafts, `pointercancel` handling, conflict and blocked-save fixes.

## Scope

- Brush, eraser and threshold brush on the stack viewer for 2D masks (millimetre sizes from the pixel spacing; pixels when there is none, labelled as such).
- Undo and redo per image; "Start from this" for a proposal's mask.
- Autosave per stroke (device draft, then server) using WP-51's path; Submit flushes.

## Out of scope

Touch, stylus pressure and region growing (WP-61).

## Acceptance

- E2E (`labelmap-2d.spec.ts`): paint and erase on a 2D image, reload: the mask is there; the WP-51 autosave matrix passes for a 2D stroke (tab close, crash, Lock, offline).
- E2E: start from a proposal's 2D mask, edit it, submit.
- `make check`, `make e2e` and the a11y sweep are green.

## Handoff notes

*Written by the session that executes this WP.*
