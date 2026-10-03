# WP-16 · Wizard II: structure, modalities, tasks

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-13b, WP-15
- **Spec:** §6 (tasks, labels), §7 (de-identification options), §11 (steps 3–5), §17 (label palette); `docs/architecture.md` §3

## Goal

The remaining manifest-editing steps, so every starter template can be built in the UI. (G1 moved edits after publishing to WP-16b, because the label orphan check needs the annotation backend and the data layer.)

## Inputs from earlier WPs

- WP-15: the wizard frame, the encrypted draft, and the TS manifest rules.
- WP-13: the plugin registry with all ten MVP types, the modality descriptors (formats, de-identification profiles and options, layouts, hanging protocols, `supportsSequences`, `annotationTypes`) and the de-identification option catalog. WP-13b: the classification and value config editors, and `FieldRenderer`.
- Task configs live in `task.config` and are checked against the type's config schema (`typeSchemaId`); a `region`-level task names its target task in `regionOf`; labels and options are `{ id, name, … }` with stable IDs (WP-01).
- Manifest text is plaintext by default; encryption is a project-level opt-in (G1, `docs/architecture.md` §3).

## Scope

- **Data structure:**
  - timepoints;
  - required series per study (modality entry, optional sequence, optional timepoints);
  - a clinical form builder (fields typed with the annotation-type vocabulary), previewed with `FieldRenderer`.
- **Modalities:** the catalog grouped by category, with search. Per entry: name, sequences (when the plugin supports them), accepted formats, de-identification profile and options, default layout and hanging protocol.
- **Annotation tasks:**
  - pick a type from the catalog and bind it to a level and, at the series and asset levels, a modality entry (only types the entry's descriptor lists); region tasks pick their `regionOf` task;
  - config through the type's config editor; a shared labels editor (name, colour from the palette in order, overridable, optional ontology code) serves the geometry and labelmap types;
  - required, readers, review workflow, auto-accept;
  - a show-if builder for the condition AST.
- **Encrypted text switch:** a project-level setting that encrypts names and guideline texts as `EncryptedText` under the current epoch. It is inferred from the published manifest (any encrypted field means on).

## Out of scope

- Edits after publishing and orphan checks (WP-16b).
- The processors step (WP-31) and the guides step (WP-34).

## Acceptance

- Each starter template can be recreated through the UI, and the exported result equals the template JSON (Playwright, one test per template).
- With the switch on, names in the published manifest are `EncryptedText` and display decrypted for members.
- axe on every step, both themes.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
