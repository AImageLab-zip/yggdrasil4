# WP-13 · Plugin API and non-geometric annotation types

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-01, WP-06
- **Spec:** §1 (principle 3), §5 (modality contract), §6 (three layers, built-in types), §11 (show-if); `docs/architecture.md` §3, §14

## Goal

Define the plugin contracts every built-in and third-party plugin implements. Ship the catalog data the wizard needs, and the first annotation-type plugins together with the field renderer used by task panels and clinical forms.

## Scope

- **`packages/plugin-api`** (TS types plus a registry):
  - **Modality plugin:**
    - descriptor and accept rules;
    - ingest pipeline interface (runs in a worker);
    - viewer component slots;
    - annotation compatibility;
    - exporter type: a placeholder only, since export is Phase 2.
  - **Annotation-type plugin:** body schema ref, task-config schema ref, allowed targets and selectors, input component, overlay renderer interface, validators, aggregation rule ID.
  - The registry resolves `id@major` refs.
- **Catalog data:**
  - modality descriptors for `ygg.volume@1` (CT, MRI, CBCT, PET/CT; DICOM, NIfTI, NRRD), `ygg.image2d@1` (projection radiography, photos; DICOM, PNG, JPEG) and `ygg.forms@1`;
  - the de-identification option catalog (ids, labels, defaults).
  - All of it is validated against `specs`.
- **`plugins/annotation-classification`:** single, multi, boolean, ordinal, with number keys selecting options.
- **`plugins/annotation-values`:** number (with optional unit) and free text.
- **Show-if evaluator** for the condition AST defined in `specs`.
- **`FieldRenderer`:** renders an ordered list of fields (tasks or clinical form fields) with values, validation and required markers.

## Out of scope

- Geometry and labelmap types (WP-27, WP-28).
- Modality ingest and viewers (WP-22–WP-24).
- Task panel wiring (WP-26).

## Design notes

- Built-in plugins use exactly the public contract; there are no private shortcuts (spec §1).
- New UI components go into `packages/ui` with tests.

## Acceptance

- Unit tests for registry resolution, validators and the show-if evaluator.
- Component tests with axe and keyboard selection.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
