# WP-59 · Shape editing and accessibility: relabel, holes, single-pointer edits

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-52; after WP-54g (the last export WP)
- **Spec:** §6 (geometry), §12 (WCAG 2.2 AA; precision tools); `docs/architecture.md` §11

## Goal

Shapes can be relabelled, polygons can get holes, and every edit has a single-pointer and keyboard path, so drawing meets WCAG 2.5.7 for editing as it already does for creation.

## Inputs from earlier WPs

- WP-27: a shape cannot be relabelled from the panel, although `LabelInput` exists; polygons with holes display and edit, but drawing makes outer rings only.
- WP-37: moving or reshaping a shape needs a drag (`packages/cornerstone/src/ShapeOverlay.tsx`); drawing a box has a two-click alternative. The keyboard-only pass (`apps/web/e2e/a11y-routes.spec.ts`) covers form tasks, not drawing.
- WP-52: in-progress shapes and edits live in device drafts; edits commit on `pointercancel` and page hide.

## Scope

- **Relabel** a selected shape from its row in the panel (the shape's label control), autosaved.
- **Holes:** a "cut hole" mode that draws an inner ring into the selected polygon (same finishing gestures as polygons).
- **Single-pointer edits:** select a shape, then click a handle and click its destination (move a vertex, a box corner, or the whole shape by its centre handle); arrow keys nudge the selected shape or vertex (with a modifier for larger steps), Delete removes a selected vertex where valid.
- **Keyboard pass:** extend the keyboard-only E2E to draw a box and a point with the keyboard alternatives that exist, and to move and relabel a shape.
- The workspace tour and cheat sheet name the new gestures (messages through FormatJS).

## Out of scope

Touch and stylus input (WP-61). Proposals in annotate mode (WP-60).

## Acceptance

- Vitest for the geometry operations (move by click-click, nudge, insert a hole, delete a vertex) including invalid results refused (a polygon below three vertices).
- E2E: relabel a box, cut a hole in a polygon, move a shape by two clicks and by arrow keys; reload: all kept.
- The keyboard-only pass covers drawing and editing; axe finds no violation on the workspace in both themes.
- `make check` and `make e2e` are green.

## Handoff notes

*Written by the session that executes this WP.*
