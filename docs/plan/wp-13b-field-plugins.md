# WP-13b · Classification and value plugins, field renderer

- **Status:** done-with-followups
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

**What exists**

- **`packages/ui`**: new field components, each with label, description, error, a required marker and `data-guide` (tests in `tests/fields.test.tsx`, gallery section "Choice fields" and "Value fields").
  - The components: `RadioGroup`/`Radio`, `CheckboxGroup` (of `Checkbox`es with a `value`), `ToggleButtonGroup`/`ToggleButton`, `NumberField` (steppers, optional `unit` suffix) and `TextArea`.
  - `ToggleButtonGroup` is a segmented row. With `selectionMode="single"` it is a radio group, and pressing the selected button clears it.
  - React Aria's toggle group is not a form field, so the component names the group by `aria-labelledby` and links the description and error by `aria-describedby`.
  - `FieldLabel` (internal) adds the required `*`, hidden from screen readers, to every field label, `TextField` and `Select` included.
  - `tokens.css` gains `[data-density="compact"]`, so a subtree can force compact inside a comfortable one.
  - `@yggdrasil/ui/testing` exports `expectNoAxeViolations` for other packages' tests.
- **`packages/plugin-api`**:
  - `InputProps` gains `errorMessage` (localized by the host) and `text: TextLookup`. `ConfigEditorProps` gains `text`.
  - `TextLookup` resolves a manifest `Name`/`Text`: plaintext, decrypted `EncryptedText` or a placeholder.
  - `undefined` means unanswered: inputs report it when cleared rather than emitting a body their schema rejects.
  - `@yggdrasil/plugin-api/testing` has `renderInput`/`renderEditor`: a live-state test harness inside an English `IntlProvider`.
- **`plugins/annotation-classification`**:
  - Inputs:
    - `SingleChoiceInput`: a radio list.
    - `MultipleChoiceInput`: a checkbox list; bodies list choices in option order, an empty selection is `undefined`, and the bounds show as a description.
    - `YesNoInput`: Yes/No toggles.
    - `OrdinalScaleInput`: a toggle row.
  - `NumberKeys` (spec §12): while focus is inside a field, digits 1–9 and 0 pick option N, or toggle it for multiple choice. Keys with a modifier pass through. The radio and checkbox rows show the digit as an `aria-hidden` `Kbd`.
  - Config editors: `SingleChoiceEditor`, `MultipleChoiceEditor` (plus minimum/maximum selected) and `OrdinalScaleEditor`. Boolean has no config, so it has no editor.
  - They share the exported `OptionsEditor`: name and ID per row, move up/down, remove down to the schema minimum, and add (`option-N`). It flags invalid or duplicate IDs at the row and keeps fields it does not edit (`code`, `guideline`).
- **`plugins/annotation-values`**:
  - `NumberInput`: a unit suffix, the bounds as `minValue`/`maxValue` (React Aria clamps on commit), no fraction digits with `integer`, and the range as a description.
  - `TextInput`: one line, or `TextArea` when `multiline`, with native `maxLength`.
  - `NumberEditor` and `TextEditor`. Empty fields remove their key (`withOptional`), so configs match the templates' shape.
- **`apps/web/src/fields/`**:
  - `check.ts`:
    - `Field`: `ShowIfItem` plus `name`, `type`, `config`. Tasks and form fields both fit.
    - `FieldContext`: `items`, `path`, `answer`, for show-if across levels.
    - `resolveFields(fields, values, registry, context?)` returns, per field, `{ type, config, visible, required, problem? }`.
    - Problem codes: `required`; `config` for an unknown type or an invalid config; `schema`; otherwise the type's first `PayloadProblem` code.
    - Hidden fields keep their values but are neither required nor checked. Their own answers feed show-if through each type's `conditionValue`, and a body its schema rejects counts as unanswered.
  - `FieldRenderer.tsx`:
    - Renders the visible fields with their type's `input`, with `data-guide="field-<id>"`.
    - A field without a usable input or config shows a one-line note instead.
    - Missing-required errors appear only with `showMissing`; invalid values always show.
    - The `decrypt(text)` hook is synchronous: decrypt the manifest's texts first. Without it, encrypted names read "Encrypted".
    - `density` sets `data-density`; it is inherited when omitted.
  - `apps/web/src/styles.css` is now the CSS entry. It imports `@yggdrasil/ui/styles.css` and adds `@source "../../../plugins"`. The directory form is needed: a `plugins/*/src` glob matched nothing.
  - `scripts/messages.ts` extracts `../../plugins/*/src` as well. New catalog namespaces are `classification.*`, `values.*` and `fields.*`.

**Deviations and decisions**

- **Plugin component text goes through FormatJS**, unlike descriptor text, which stays plugin-supplied English (WP-13). Recorded in `docs/architecture.md` §3.
  - A third-party plugin's messages are not in the app catalog, so react-intl falls back to their `defaultMessage`.
- **Number keys are scoped to the focused field.** A panel-wide binding (a digit going to the current task) is WP-26's, with the shortcut registry of WP-20.
- **`FieldRenderer` lives in `apps/web`, not a package.** Its only consumers (wizard, upload, task panel) are there.
- No app-wide plugin registry yet: `FieldRenderer` takes a `registry` prop. The WP-13 follow-up to assemble one (`apps/web/src/plugins.ts`) still stands for WP-15/16/20.

**Follow-ups**

- **WP-16**:
  - The wizard's initial config for a new task is its own; the plugins export no defaults. Single choice needs two options to be valid.
  - Ontology codes and guidelines for options are not edited by `OptionsEditor`; it preserves them. The shared labels editor may add them.
  - Config editors write names as plaintext. With the encrypted-text switch on, encrypt them at publish.
- **WP-26**: panel-wide number keys and the `?` cheat sheet entry. Pass a `FieldContext` with all tasks, the target path and the reader's answers at other levels.
- **WP-06 list**: ToggleButtonGroup is done; the other "added later" components remain.

**Gotchas**

- React Aria `NumberField` displays a controlled value clamped to `minValue`/`maxValue`. A stored value outside new bounds shows clamped, while `FieldRenderer` still reports it ("Above the maximum.").
- From an empty `NumberField`, the first arrow step lands on `minValue` (or 0).
- The `NumberKeys` wrapper is a plain `div` with `onKeyDown`, because React Aria's groups do not accept keyboard handlers. Keep the biome suppression's reason if you touch it.
- A required label's text content now ends with `*` (the accessible name does not). Match fields by role and name (`getByRole("textbox", { name })`, `getByLabel`), not by label text; `e2e/helpers.ts` was adjusted for the recovery-word labels.
- The web `vitest` setup has no global cleanup: component tests there call `afterEach(cleanup)`.
