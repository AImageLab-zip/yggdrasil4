# WP-20 · Viewer shell and worklist

- **Status:** done-with-followups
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

**What exists**

- **`packages/ui`:** `Tree` / `TreeItem` (React Aria's tree inside a `Virtualizer` with a fixed-row `ListLayout`, `rowHeight` 32 by default; give the tree a bounded height; `TreeItem` takes `content` plus nested items or a `Collection`, with a chevron button and indentation from `--tree-item-level`) and `Sheet` (a dismissable modal anchored to the bottom edge; put a `Dialog` in it). Both in the gallery; tests in `tests/tree.test.tsx` (1000 rows render fewer than 100, keyboard expansion and selection, axe).
- **`packages/viewer-shell`** (`@yggdrasil/viewer-shell`; React, React Aria and `@yggdrasil/ui` only, no rendering library):
  - `WorkspaceShell` (`header`, `worklist`, `taskPanel`, children = the viewer area, `onGuide`, `undoScope`): thin top bar (worklist and task toggles, focus mode, shortcuts, Guide), worklist `aside`, viewer `main` with `data-theme="dark"` on `bg-bark-950` and a `Toolbar` (Undo and Redo first), task `aside` with the side-panel slot after the task content. `F` toggles focus mode (zones get `hidden`, the toolbar becomes a floating palette with an exit button). Below 48rem (`COMPACT_QUERY`) the asides become `Sheet`s opened from the top bar; `useShell().dismissPanels()` closes them.
  - `shortcuts.ts`: `ShortcutRegistry` (`register` → unregister function, `ShortcutConflictError` on canonical keys or ID, `handle(event)`, `list`, `subscribe`), `parseKeys`, `normalizeKeys`, `eventKeys`. Built-ins: `shell.focus-mode` `f`, `shell.shortcuts` `?`, `shell.undo` `mod+z`, `shell.redo` `mod+shift+z`.
  - `undo.ts`: `UndoStack` (`push`, `undo`, `redo`, `clear`, `getState` → `{canUndo, canRedo, undoLabel, redoLabel}`, `subscribe`); unlimited depth; a throwing `undo`/`redo` leaves the stack unchanged.
  - `context.ts`: `useShell`, `useShortcut(shortcut | null)` (registers while mounted; `run` may change freely), `useUndo`, `useShortcutList`.
  - `slots.tsx`: `ToolbarGroup` and `SidePanel` (portals into the shell's zones), `ViewerSlot` (`plugin`, `target`, `layout`, `fallback`; layout switcher as a toolbar group when the plugin has viewers for more than one layout), `viewerLayouts(plugin)`.
  - `CheatSheet.tsx`: the `?` dialog, grouped by `Shortcut.group`, keys named per platform (`keyLabels`).
  - Its strings are `viewerShell.*` messages; `apps/web/scripts/messages.ts` extracts them and `apps/web/src/styles.css` adds its sources to Tailwind.
- **`apps/web`:**
  - Route `/projects/$projectId/workspace?item=<patient, study or series ID>` (`pages/Workspace.tsx`), linked from the project page as "Open the workspace" (`project-workspace`, for active, read-only and archived projects). It sets `staticData.immersive`: `Layout` renders only the page once the keys are unlocked (and the usual chrome around the unlock screen before). `AccountMenu` (with `compact`) is now its own component in `shell/Layout.tsx` and sits in the workspace top bar too.
  - `workspace/worklist.ts`: `worklistTree(index, query)`, `locate(index, id)` (item and ancestors), `ancestorKeys`, `patientStatus(completion)` (`done` when every flag is true, `started`, `todo`) and `progress(index)`.
  - `workspace/Worklist.tsx`: search on pseudonyms, a site filter for members with no site (and more than one site), "Site: X" for site-scoped members, the count, unreadable rows as a warning line, refresh, and the tree (patients with status icon and site; studies with label or timepoint and date; series with description, modality ID and image count or "No images"). Its view (`WorklistView`: text, site, expanded rows) lives in the page.
  - The top bar shows the project (link to its page), the open patient, "Patients complete" (from completion flags) and the account menu. The viewer area resolves the series' `plugin` in `plugins.ts` and renders `ViewerSlot` with the manifest entry's layout; today no plugin has viewers, so it says so. The task panel shows the open item (`item-summary`) until WP-26.
- **Guide anchors:** `workspace`, `workspace-top-bar`, `workspace-worklist`, `workspace-viewer`, `viewer-toolbar` / `tool-palette`, `workspace-task-panel`, `toggle-worklist`, `toggle-tasks`, `open-worklist`, `open-tasks`, `worklist-sheet`, `task-sheet`, `focus-mode`, `exit-focus-mode`, `open-shortcuts`, `guide-button`, `undo`, `redo`, `viewer-layouts`, `shortcut-cheat-sheet`, `shortcut-<id>`, `workspace-project`, `workspace-patient`, `workspace-progress`, `worklist-search`, `worklist-site`, `worklist-scope`, `worklist-count`, `worklist-unreadable`, `worklist-refresh`, `worklist-tree`, `worklist-patient|study|series`, `item-summary`.

**Verification**

- `make check` green (Vitest: ui 37, viewer-shell 22, web 82, …; pytest 646). `make gen`: no drift.
- Component tests (`packages/viewer-shell/tests/`): zones and collapse, focus mode with the floating palette, keys typed into fields, a plugin claiming `F` failing with `ShortcutConflictError`, the cheat sheet (including a plugin's shortcut, gone after it unmounts), the Guide button, the undo stack through buttons and `Ctrl+Z` / `Ctrl+Shift+Z` and its clearing on a new `undoScope`, the phone layout's sheets (with a plugin side panel), `ViewerSlot` layouts and fallback; axe on the shell, focus mode, cheat sheet and sheets. Registry and stack unit tests in `shortcuts.test.ts`. Worklist tests in `apps/web/src/workspace/Worklist.test.tsx` (tree, statuses, search, site filter, scope, unreadable rows, expansion of the selected item, axe).
- E2E (`e2e/projects.spec.ts`, real API, worker and Garage): Ada's worklist has SEED-001 (Modena) and SEED-002 (Bologna); site filter and search; opening the CT series sets `?item=`, the patient and the summary; undo and redo are disabled; focus mode with `F`; the cheat sheet; collapsing the worklist keeps the selection; axe (light and dark) on the shell, the worklist, focus mode and the cheat sheet. Chiara's worklist has only SEED-002, says "Site: Bologna" and has no site filter; at 390 × 844 the panels are bottom sheets (worklist sheet closes on selection, task sheet shows the summary); axe there too.
- `make e2e`: 34/34. `CI=1 playwright test e2e/projects.spec.ts --repeat-each 2 --retries 0 --workers 1`: 15/15. (With several workers, `--repeat-each` runs two repeats of one test at once and both sign the same seeded account in, which `seeded.ts` already warns against.)

**Decisions and deviations**

- **The Guide button opens the keyboard shortcuts** until WP-34 passes `onGuide` to start a tour.
- **Per-node status** is the patient's (its completion flags are the only plaintext progress); studies show their date and series their image count, or "No images" for a series without complete assets.
- **Refetch policy:** WP-19's `staleTime` 30 s and refetch on focus, plus a Refresh button.
- **Undo and conflicts in E2E:** no plugin in the app registers commands or shortcuts yet, so the E2E suite checks the buttons, the keys and the cheat sheet; the stack and conflict behaviour are covered by component tests with a test plugin.

**Follow-ups**

- **WP-23:** give `ygg.volume@1` and `ygg.image2d@1` `viewers` by layout; viewers use `ToolbarGroup`, `SidePanel`, `useShortcut` and `useUndo`. `ViewerProps` has no data access yet: add what the host must pass (the project ID or an asset reader over `assetLoader`/`seriesAssetsQuery`), since plugins cannot import `apps/web`.
- **WP-24:** the hanging-protocol API belongs in `packages/viewer-shell` next to `ViewerSlot`.
- **WP-26:** replace `ItemSummary` with the task panel (`taskPanel` prop); "Next item"; per-task progress in the top bar; number keys through `useShortcut` (digits are free).
- **WP-34:** pass `onGuide`; the anchors above are stable.
- **Worklist:** clinical-form filters (the index supports `FormFilter` predicates) have no UI yet.

**Gotchas**

- Character keys typed while the worklist tree has focus go to its typeahead (React Aria stops them), so `F` there does not toggle focus mode; tests click the viewer first.
- Shortcuts are ignored inside any `role="dialog"`, which includes the phone layout's sheets.
- Sheets unmount their content when closed: keep state that must survive (like `WorklistView`) outside the zone.
