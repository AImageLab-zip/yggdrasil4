# WP-55 · Region-level tasks I: the panel and annotating

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-52; after WP-54g (the last export WP)
- **Spec:** §6 (annotation levels, region-level tasks), §11 (`regionOf` in the manifest), §12 (task panel); `specs/README.md` (manifest rules); `docs/architecture.md` §10, §11

## Goal

Tasks attached to a drawn region (a shape or a labelmap segment's annotation) can be answered: select a shape, see its region tasks in the panel, answer them with autosave, and submit them with their section.

## Inputs from earlier WPs

- Open since WP-26 and carried by WP-27, 28, 34 and 37: the panel's `sectionsOf` leaves region tasks out, and the queue skips them. WP-27's note: show a selected shape's region tasks in its section with `target: {kind: "annotation", id}`; their first save must wait for the shape's create to reach the server.
- The API already handles `regionOf` (`apps/api/src/ygg_api/annotations/tasks.py`, `annotations/service.py`, `projects/manifests.py`) and manifest rule 6 covers `regionOf`.
- WP-51/52: the autosave pipeline (`AnnotationSession`, device drafts, background sync, in-progress shapes), which region answers must use.

## Scope

- The task panel shows, for the selected shape (or labelmap annotation), the region tasks whose `regionOf` names its task, as a sub-section with the shape's label; selecting another shape switches it.
- Answers autosave like any other (device draft, then server); the first server save waits for the parent's create, and a draft made while the parent is still local is kept with it.
- Deleting a shape tombstones its region annotations (or the API refuses while they exist: follow the server's rule and show it).
- Submit of a section includes its region answers; required region tasks count toward completion.
- Shape list and viewer: a shape with unanswered required region tasks is marked.

## Out of scope

Queue, review mode, processor proposals and the tour (WP-56).

## Acceptance

- Vitest: `sectionsOf` lists region tasks for a selected shape and none otherwise; a region answer's first save waits for the parent's create.
- E2E (`region-tasks.spec.ts`, a manifest with a box task and a classification `regionOf` it): draw a box, answer its region task, reload: the answer is there; the WP-51/52 autosave matrix passes for a region answer (tab close, Lock, offline).
- E2E: submitting the section with a required region task unanswered is refused with the task named.
- `make check`, `make e2e` and the a11y sweep are green.
- Split point if needed: this WP may end `partial` after the panel and autosave, leaving the completion marks.

## Handoff notes

**What exists**

- **`annotate/tasks.ts`:** `RegionParent` (a shape's or saved mask's slot key, task, annotation ID and target), `RegionSection`, `Section.regions`; `regionTasksOf(manifest, taskId)`; `sectionsOf(manifest, item, shown = [])` attaches the region tasks of the parents in `shown` to the section holding them; `regionSlotsOf(manifest, parents, answerable)` gives every parent a slot per region task (`target: {kind: "annotation", id}`).
- **`annotate/regions.ts`** (new): `regionParents(slots, isMask)` (shapes with a value; masks only once on the server, since a mask's annotation ID is settled by its first save), `isRegionField` (types without `shape` or `assets`: region-level shapes and masks are not offered), `slotAnswers` (show-if lookup over session slots, now also the panel's), `regionContext`/`regionFields` (show-if path down to `annotation`), `missingRegions`.
- **Session** (`annotate/session.ts`): `SlotState.waiting`: a region answer whose parent slot is not on the server yet is not sent (its create would be `unknown-target`); `set()` releases the waiting children when the parent's slot gets its server annotation (create, a recovered earlier attempt, a list refresh). Dropping a shape (`drop`) or deleting a parent on the server drops its region slots and device drafts (the server tombstones them). `regionsOf(parentId)` and `adopt(parentId, regions)` move answers to a redrawn shape (undo of a deletion, redo of a draw; `annotate/shapes.ts`). `submit` now also submits a slot whose draft save was in flight when Submit was pressed (it used to stay a draft) and throws `waiting` for an answer whose parent is not saved.
- **Panel:** `TaskPanel.tsx` computes the parents on the item's targets (keyed so slot changes do not reload), loads their region slots, shows the selected shape's region tasks and the saved masks', and gives region tasks number keys when focused. `AnnotateSection.tsx`: `fieldBlock` (the plain task field, shared), `regionBlock` (`data-guide="region-tasks"`, `data-parent`, heading "{name}: region tasks") under the selected item of `ShapeTaskField` (`region` prop) or under the mask field; Submit includes region answers after their parents, and is refused with "Answer {task} for {shape} first." (the shape is selected) while a shown required region task is unanswered; required region tasks count in `allSubmitted` and the save state.
- **Marks:** `WorkspaceShapes.pending` (slot keys; computed in `useWorkspaceShapes` from the open item's `path`, a new option) → `ShapeTaskField` badge "Tasks to answer" (`data-guide="shape-pending"`, item `data-pending`) and `Shape.pending` (`@yggdrasil/viewer-shell`) → `ShapeOverlay` draws a warning dot above the shape (`data-guide="shape-pending"`, `g[data-pending]`). Shape items carry `data-annotation` (their annotation ID).
- **Unsaved drafts:** a region draft is labelled "Region" and has no Open (its target is not a worklist item).

**Verification** (this session)

- Vitest: `tasks.test.ts` (region tasks listed for a shown shape and none otherwise; region slots for every parent), `session.test.ts` "region answers (WP-55)" (first save waits for the box's create, offline; recovery of a box and its answer both only on the device, loaded child first; leaving with the shape and coming back on undo; shape submitted before its answer; a draft save in flight at Submit).
- E2E `region-tasks.spec.ts` (6 with the seed): draw a box, answer its region task, reload: the answer is back and on the server on that box; selecting another box switches the region tasks; the autosave matrix (a) tab close, (c) offline and reload, (d) Lock, each with the box and its answer drawn and cut short together; Submit refused naming the task, the box marked in the list and the viewer until answered; deleting the box deletes its answer on the server.
- `make check`: green (web 398 tests, cornerstone 57, pytest 1257 passed, 7 skipped). `make e2e`: 114 passed, 2 skipped (opt-in), the a11y sweep included.

**Deviations and decisions**

- **Masks take region tasks once saved on the server**: before its first save a mask's slot has a provisional ID that a reload replaces, so answers made on it would lose their parent. Shapes have a fixed ID from the moment they are drawn (a shape in progress already has it).
- **Deletion:** the server already tombstones region annotations with their parent (WP-25); the client follows it rather than refusing the deletion, and undo brings the answers back on the redrawn shape.
- **Region-level geometry or labelmap tasks** (allowed by rule 3 if the modality's descriptor lists the type) are not offered in the panel.

**Follow-ups**

- WP-56 (as planned): queue, review mode, processor proposals and the tour for region tasks. The progress list does not count region tasks yet.
- A shape whose "Keep mine" after a deletion elsewhere gives it a new annotation ID keeps its region answers on the old ID (they then fail as `unknown-target` and are listed as refused).
- Region answers' show-if reads the item's path as the panel shows it; a region task conditioned on an asset-level answer reads the image the panel has chosen, not the shape's own image.

**Gotchas**

- The panel's region slot infos depend on the session's shape slots: `parents` is memoized on a key string, so loading slots does not loop.
- E2E: a new box is selected (its region tasks show at once); Escape after drawing puts the tool down without deselecting. Tests in a worker share the project, so `region-tasks.spec.ts` answers every box it draws before the Submit test runs.
