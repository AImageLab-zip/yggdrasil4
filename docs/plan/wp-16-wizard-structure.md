# WP-16 · Wizard II: structure, modalities, tasks

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-15
- **Spec:** §6 (tasks, labels, lifecycle), §7 (de-identification options), §11 (steps 3–5; edits after data exists), §17 (label palette)

## Goal

The remaining manifest-editing steps, and safe versioned edits once the project holds data.

## Scope

- **Data structure:**
  - timepoints;
  - required series and sequences per study;
  - a clinical form builder (fields typed with the annotation-type vocabulary), previewed with `FieldRenderer`.
- **Modalities:** the catalog grouped by category, with search. Per modality: accepted formats, de-identification options, default layout and hanging protocol.
- **Annotation tasks:**
  - pick a type from the catalog and bind it to a modality and a level;
  - labels: name, colour from the palette (overridable), optional ontology code;
  - options, scale or unit;
  - required, readers and review workflow;
  - a show-if builder.
- **Placeholders:** the processors step is filled by WP-31 and the guides step by WP-34.
- **Edits after publishing:**
  - each edit creates a new manifest version, with a diff view;
  - the server runs task-level orphan checks (WP-25);
  - a client-side label orphan check decrypts the bodies of the affected tasks, counts label usage, and blocks the removal of labels in use.

## Out of scope

Example images in label guidelines (WP-34).

## Acceptance

- Each starter template can be recreated through the UI, and the result equals the template JSON.
- Removing a label that is in use is blocked, and the dialog shows the count.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
