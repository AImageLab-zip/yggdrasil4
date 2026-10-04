# WP-16b · Manifest edits after publishing

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-16, WP-19, WP-25
- **Spec:** §6 (manifest changes that would orphan annotations), §11 (edits after data exists)

## Goal

Admins keep editing a published manifest safely: every change is a new signed version, and changes that would orphan annotations are blocked. (Split from WP-16 at G1.)

## Inputs from earlier WPs

- Each published manifest has `manifestVersion` one higher than the previous; `GET …/manifests` and `GET …/manifests/{version}` return exact bytes (WP-09).
- WP-25 implements `manifests.orphan_problems`: the server refuses a version that removes a task with live annotations, or changes its type, level, modality or `regionOf` (code `orphan`, pointer `/manifest/tasks` or the changed member). Option, level and label IDs live inside encrypted bodies, so only clients can count them: the client check below covers options and levels as well as labels (WP-25 handoff).
- WP-19 decrypts rows and small objects in the worker; WP-25 lists annotations by task.

## Scope

- **Edit mode** of the wizard steps on a published manifest, producing the next version.
- **Diff view** between the published version and the draft (added, removed and changed tasks, options, labels and modality entries).
- **Server orphan errors** shown against the step and field they concern.
- **Client-side label, option and level orphan check:** for each label, option or level the draft removes, decrypt the bodies of the affected tasks' annotations in the worker, count the uses, and block the removal while any remain, showing the count.

## Out of scope

Migrating or archiving annotations to unblock a removal (Phase 2, with export and snapshots).

## Acceptance

- Removing a label in use is blocked and the dialog shows the count; removing an unused label publishes version n+1.
- A server-side orphan refusal (a removed task with annotations) is shown on the right field.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
