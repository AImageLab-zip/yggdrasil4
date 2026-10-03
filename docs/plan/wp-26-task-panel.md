# WP-26 · Task panel and annotation workflow

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-13b, WP-20, WP-25
- **Spec:** §6 (lifecycle), §12 (annotation workflow, number keys); `docs/architecture.md` §4.7

## Goal

Annotators work through a queue with a task panel generated from the manifest, and drafts are never lost.

## Inputs from earlier WPs

- WP-25: the annotation API (revisions, transitions, queue, progress counts). WP-13/13b: `FieldRenderer`, the classification and value plugins, the show-if evaluator and the payload validators. WP-20: the shell's task panel zone, shortcut registry and undo stack.
- WP-14/19: object-key operations in the worker. Annotation payloads are `annotation-payload` small objects bound to the annotation ID and revision.
- Plaintext never goes into unencrypted IndexedDB (`docs/architecture.md` §4.7).

## Scope

- **Task panel:**
  - only the tasks for the current level and modality, in manifest order, with required tasks marked and show-if applied;
  - rendered with `FieldRenderer` and the annotation-type plugins.
- **Autosave** every few seconds: first to IndexedDB encrypted under the annotation's object key, then to the server.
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
