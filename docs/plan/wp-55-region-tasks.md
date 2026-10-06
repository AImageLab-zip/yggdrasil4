# WP-55 · Region-level tasks I: the panel and annotating

- **Status:** todo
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

*Written by the session that executes this WP.*
