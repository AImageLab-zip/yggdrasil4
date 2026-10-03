# WP-26 · Task panel and annotation workflow

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-13, WP-20, WP-25
- **Spec:** §6 (lifecycle), §12 (annotation workflow, number keys)

## Goal

Annotators work through a queue with a task panel generated from the manifest, and drafts are never lost.

## Scope

- **Task panel:**
  - only the tasks for the current level and modality, in manifest order, with required tasks marked;
  - rendered with `FieldRenderer` and the annotation-type plugins.
- **Autosave** every few seconds: first to encrypted IndexedDB (under the annotation's object key), then to the server.
- **Submit**, and a **review mode** to accept or reject with an encrypted reason.
- **Queue:** "Next item" uses the queue endpoint. Progress bars show completion per task.
- **Keyboard:** number keys select classification options.
- **Conflicts:** a revision mismatch is handled with a clear choice for the user.

## Out of scope

Drawing tools (WP-27, WP-28) and processor proposals (WP-31).

## Acceptance

- E2E: annotate a classification and a free-text field on the seed project, reload and see the draft restored, submit, and a reviewer accepts.
- A draft from a tab that was closed is recovered.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
