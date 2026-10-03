# WP-20 · Viewer shell and worklist

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-13, WP-19
- **Spec:** §5 (core Viewer Shell), §12 (workspace zones, worklist, mobile and tablet, accessibility)

## Goal

`packages/viewer-shell`: the annotation workspace chrome that hosts modality plugins, with the worklist. It must not depend on any rendering library. (G1 moved the worklist here from WP-19, and the hanging-protocol API to WP-24, where layouts are implemented.)

## Inputs from earlier WPs

- WP-13: the modality plugin contract (viewer slots, annotation compatibility) and the registry.
- WP-19: the decrypted index store and the entity metadata schema.
- Project routes live under `keysRoute` (WP-14). The viewer canvas is the dark `bark-950` surface; `data-theme="dark"` can be forced on a subtree (WP-06).

## Scope

- **Workspace route** for a project, with four zones:
  - a thin top bar: project, patient, progress, guide button;
  - a collapsible worklist;
  - the viewer area, always on the dark surface;
  - a collapsible task panel.
- **Worklist:** a tree (patient → study → series) over the WP-19 index, virtualized, with search, per-node status and site scoping as the server applied it. Add `Tree` (and virtualization) to `packages/ui`.
- **Slots API** for plugins: toolbar groups, viewer layouts, side panels. Plugins fill slots and never build page chrome.
- **Keyboard:** a shortcut registry with conflict detection, plus a `?` cheat sheet listing every registered shortcut.
- **Undo/redo:** a stack API that plugins push commands onto.
- **Focus mode:** `F` hides everything except the viewer and a floating tool palette.
- **Responsive:** on phones the viewer goes full screen and the panels become bottom sheets.
- **`data-guide` anchors** on every zone and control.

## Out of scope

- Hanging protocols (WP-24) and Cornerstone integration (WP-23).
- Task content (WP-26).

## Acceptance

- Component and E2E tests cover focus mode, shortcut conflicts, the cheat sheet, the undo stack and the phone layout.
- The seed project is browsable in the worklist; Chiara sees only Bologna.
- axe reports zero violations on the shell and the worklist.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
