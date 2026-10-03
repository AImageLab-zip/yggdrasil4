# WP-13b · Classification and value plugins, field renderer

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-06, WP-13
- **Spec:** §6 (built-in types, typical UI), §11 (clinical forms, show-if), §12 (number keys select options, accessibility)

## Goal

The first annotation-type plugins and the field renderer that task panels, clinical forms and the wizard preview share. (Split from WP-13 at G1.)

## Inputs from earlier WPs

- WP-13: the annotation-type plugin contract (input component, config editor), the registry with all ten MVP types, the payload validators and the show-if evaluator.
- Config and body schemas per type in `specs/types/<type id>/` (WP-01): options and levels are `{ id, name, code?, guideline? }`; `name` may be `EncryptedText`, which the renderer shows decrypted when a decryption hook is supplied and as a placeholder otherwise.
- `packages/ui` has Button, TextField, Checkbox, Select, Menu, Dialog, Tabs, Toast, Badge, Kbd and ProgressBar; add new components (ToggleButtonGroup, RadioGroup, NumberField, TextArea…) there with tests, reusing `overlayClasses` and `buttonClasses` (WP-06).

## Scope

- **`plugins/annotation-classification`:** single, multi, boolean, ordinal; input components and config editors; number keys select options.
- **`plugins/annotation-values`:** number (with optional unit and bounds) and free text; input components and config editors.
- **`FieldRenderer`:** renders an ordered list of fields (tasks or clinical form fields) with values, validation, show-if and required markers, in compact and comfortable densities.

## Out of scope

Task panel wiring (WP-26), the clinical form builder (WP-16), geometry and labelmap tools (WP-27, WP-28).

## Acceptance

- Component tests with axe and keyboard selection for every input and config editor.
- `FieldRenderer` tests: show-if hides and un-requires fields, values validate against the body schemas, encrypted names render through the hook.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
