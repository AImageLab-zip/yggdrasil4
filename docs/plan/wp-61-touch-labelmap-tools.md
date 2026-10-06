# WP-61 · Touch, stylus and labelmap tools

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-58
- **Spec:** §12 (touch and tablets; precision tools); `docs/architecture.md` §11

## Goal

Drawing and painting work with touch and stylus, and the two optional labelmap tools from WP-28 exist.

## Inputs from earlier WPs

- WP-27, WP-28: Cornerstone's touch listeners still pan or window while drawing or painting; nothing was tested on tablets or phones.
- WP-28: region growing and stylus pressure were optional extras, not done.
- WP-51: `pointercancel` commits a stroke. WP-42 moved mask parsing into a worker (the WP-28 follow-up about main-thread parsing is closed there).

## Scope

- While a drawing or painting tool is armed, touch and pen input go to the tool and not to Cornerstone's pan and window; two-finger gestures keep panning and zooming.
- Stylus pressure scales the brush radius (within the set size), when the device reports pressure.
- Region growing: a seeded flood within an intensity range from the clicked voxel, limited to the current slice or a bounded 3D region, as one undoable stroke.
- Check the workspace on a tablet-sized viewport with touch emulation; fix what breaks.

## Out of scope

Native apps; Phase 2 annotation types.

## Acceptance

- E2E with touch emulation (`hasTouch`, a tablet viewport): drawing a polygon and painting a stroke with touch create a shape and a mask without panning the image; a two-finger pinch still zooms.
- Vitest: pressure maps to radius; region growing on a synthetic volume fills exactly the connected range and is undone in one step.
- `make check` and `make e2e` are green.

## Handoff notes

*Written by the session that executes this WP.*
