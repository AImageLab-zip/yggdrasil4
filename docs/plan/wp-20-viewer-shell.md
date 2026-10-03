# WP-20 · Viewer shell UI

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-13, WP-19
- **Spec:** §5 (core Viewer Shell), §12 (workspace zones, precision basics, mobile and tablet, accessibility)

## Goal

`packages/viewer-shell`: the annotation workspace chrome that hosts modality plugins. It must not depend on any rendering library.

## Scope

- **Four zones:**
  - a thin top bar: project, patient, progress, guide button;
  - a collapsible worklist (from WP-19);
  - the viewer area, always on the dark `bark-950` surface;
  - a collapsible task panel.
- **Slots API** for plugins: toolbar groups, viewer layouts, side panels. Plugins fill slots and never build page chrome.
- **Keyboard:** a shortcut registry with conflict detection, plus a `?` cheat sheet listing every registered shortcut.
- **Undo/redo:** a stack API that plugins push commands onto.
- **Focus mode:** `F` hides everything except the viewer and a floating tool palette.
- **Hanging protocols:** an API for layout grids and series-assignment rules.
- **Responsive:** on phones the viewer goes full screen and the panels become bottom sheets.
- **`data-guide` anchors** on every zone and control.

## Out of scope

Cornerstone integration (WP-23) and task content (WP-26).

## Acceptance

- Component and E2E tests cover focus mode, shortcut conflicts, the cheat sheet, the undo stack and the phone layout.
- axe reports zero violations on the shell.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
