# WP-16 · Wizard II: structure, modalities, tasks

- **Status:** done-with-followups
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

**What exists**

- **Plugins:**
  - `apps/web/src/plugins.ts`: `registry`, the built-in `PluginRegistry` (three modalities, ten types). `src/plugins.test.ts` checks it and runs the rule-3 fixtures.
  - `@yggdrasil/ui`: `LABEL_PALETTE` and `nextLabelColor(used)` (`src/palette.ts`); a test checks them against the `--ygg-label-N` tokens. `SelectItem` now passes `textValue` for string children, so type-to-select works and React Aria stops warning.
  - `@yggdrasil/annotation-geometry`: `LabelsEditor` (name, ID, colour as uppercase hex with a swatch, optional ontology code system and code, reorder, add, remove down to one; it keeps `display` and `guideline`) and `LabelsConfigEditor`, the `configEditor` of point, box, polygon and labelmap. Segmentation imports it from geometry. Component test in `tests/components.test.tsx`.
  - `OptionsEditor` (classification) takes `idPrefix` and `addLabel`; the wizard reuses it for timepoints and sequences.
- **Rule 3 in clients:** `pluginRuleProblems(manifest, registry)` in `@yggdrasil/plugin-api` (`src/manifest-rules.ts`), with the server's pointers and codes. The server's `test_rule_3_plugin_ids` became the shared fixture `specs/fixtures/manifest-rules/3-plugin-ids.json` (pytest runs it with the others; the specs Vitest suite skips `3-*`, the web suite runs them). `checkManifest` now includes rule 3.
- **Wizard** (`apps/web/src/wizard/`):
  - `model.ts`: loose draft types, `useDraft(wizard)` → `{ draft, edit }` (one edit per user action; drops defaults such as `readers: 1`, `review: "none"`, `required: false`, empty configs and empty lists), `freshId`, `renamed`, `renameRefs` (an ID rename follows task modalities, required series, region targets, show-if refs and `guides.tasks` keys, unless the old ID was shared or the new one is taken) and `dropRefs`.
  - `items.tsx`: `NameField`, `IdField`, `ConfigField` (the type's editor, started from `initialConfig(type)`, which is the wizard's own), `RequiredField`, `ItemCard`, and `ShowIfField`, a recursive builder over eq / in / and / or / not that picks values from the referenced item's options, levels, yes/no, a number or text.
  - `StructureStep.tsx`: timepoints, required series (modality, optional sequence, optional timepoints), the clinical form builder (patient-level types with an input) and a `FieldRenderer` preview.
  - `ModalitiesStep.tsx`: entries (display name, ID, sequences when the plugin supports them, formats with all ticked left out, de-identification profile and options from the catalog, layout and hanging protocol, each "Not set" by default), and the catalog grouped by category with search.
  - `TasksStep.tsx`: type, level (the type's levels), modality (entries whose descriptor lists the type) or region target, config, readers, review, required, auto-accept, show-if (only tasks at the same or a shallower level), and the task's guideline (`guides.tasks[id]`).
  - `parts.tsx`: `ReadOnly` disables a step's sections (a disabled `fieldset`) once published. `WizardState` gains `exact` (the published bytes, shown in the review JSON), `encryptText` and `setEncryptText`.
  - Encrypted text: `text.ts` (`mapManifestText`, `sealManifestText`, `openedManifestQuery`, `hasEncryptedText`). The switch is in the Basics step ("Manifest text") and stored in the draft store (`StoredDraft.encryptText`, format still 1); `publish` seals names and guidelines (`manifest-text`, current epoch) after refetching the project keys. A published manifest is opened for display, and its switch is inferred from it. `TextType` was not extended: the manifest text uses its own query.
- **E2E** (`e2e/wizard-structure.spec.ts`, 60 s timeout per test): each starter template is built from an empty draft in the UI and its export equals `specs/templates/*.json`; the switch test publishes the dermatology template encrypted, checks the server's `EncryptedText` (epoch 1, no plaintext names) and the decrypted read-only view after a reload. axe runs in both themes on modalities, structure, tasks, processors, guides and basics (WP-15 covers keys, members and review).

**Verification:** `make check` green (pytest 601, Vitest web 66, geometry 5, ui 33, specs 258, …). `CI=1 pnpm exec playwright test --retries 0`: 29/29; `wizard` specs with `--repeat-each 3`: 22/22. `make gen`: no drift.

**Decisions and deviations**

- **Dermatology template:** `formats` is now `["png", "jpeg"]` (descriptor order), because the wizard writes formats in descriptor order. Same meaning, so no schema change; noted in the specs changelog.
- **Guidelines per task are edited in the tasks step** (they are `guides.tasks`), so the brain-tumour template can be rebuilt; the guides step (WP-34) keeps the intro and the walkthroughs.
- **Encryption happens at publish**, not while editing: the draft is already sealed in the draft store, and editors keep working on plaintext.
- **`LabelsEditor` lives in the geometry plugin** and segmentation depends on it, following the `OptionsEditor` precedent; there is no shared plugin-UI package.
- **Members read decrypted names in the wizard's read-only view.** No other page shows the manifest yet.

**Follow-ups**

- **WP-16b:** start the next draft from `openedManifestQuery(...).text` with `encryptText` from it, enable `TemplateActions` and lift `ReadOnly`. Encrypted text that cannot be opened stays encrypted and its fields show "Encrypted".
- **WP-20/26:** show decrypted manifest names to every member (worklist, task panel) through `openedManifestQuery`; pass `registry` from `plugins.ts`.
- **Not edited yet:** option and label guidelines (kept as they are), a code's `display`, and the type of an existing task (remove it and add another).
- **Spec §11 live preview** of the viewer still waits for the viewers; the clinical form has its preview.
- **Release:** the specs changelog keeps growing under "Unreleased"; tag `specs-v1.1.0` with the next minor release.

**Gotchas**

- `useDraft().edit` starts from the current text: two edits in one handler lose the first. Put both changes in one `edit`.
- Typing an ID through another item's ID leaves the references with the old one (rule 2 then flags them).
- E2E list editors: wait for the new row after each add click (`toHaveCount`), or a fast loop adds one row too many.
- The ToggleButtonGroup of a yes/no field is a radio group: `getByRole("radio", { name: "Yes" })`.
