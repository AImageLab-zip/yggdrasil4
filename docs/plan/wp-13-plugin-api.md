# WP-13 · Plugin API, catalog and validators

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-01
- **Spec:** §1 (principle 3), §5 (modality contract), §6 (three layers, built-in types), §11 (show-if); `docs/architecture.md` §3, §14

## Goal

Define the plugin contracts every built-in and third-party plugin implements, ship the catalog data the wizard needs, and the client-side rules (payload validation, show-if) that every form and panel uses. (G1 split the original WP-13; the classification and value plugins and `FieldRenderer` are WP-13b.)

## Inputs from earlier WPs

- `@yggdrasil/specs` exports the generated types, `validate(id, data)` and `typeSchemaId(typeRef, "body" | "config")` (WP-01).
- The templates already use these IDs, so the built-in descriptors and the de-identification catalog must define them (WP-01 follow-up): formats `dicom`, `nifti`, `nrrd`, `png`, `jpeg`; profiles `ps3.15-basic`, `strip-metadata`; options `retain-long-modified-dates`, `retain-patient-chars`, `clean-descriptors`; layouts `mpr`, `stack`, `mpr-3d`, `single`. `specs/fixtures/modality/descriptor-v1/valid/ygg.*.json` are a starting point. If you pick other IDs, update the templates and `scripts/seed/manifest.json` in the same PR.
- Descriptors may list `hangingProtocols` (G1); manifest rule 3 covers `hangingProtocol`.
- The API checks manifest rules 1, 2, 4 and 5 (`ygg_api.projects.manifests`); rule 3 waits for this WP (WP-09 follow-up).

## Scope

- **`packages/plugin-api`** (TS types plus a registry):
  - **Modality plugin:** descriptor and accept rules; ingest pipeline interface (runs in a worker); viewer component slots; annotation compatibility; exporter type as a placeholder only (export is Phase 2).
  - **Annotation-type plugin:** type ref, body and task-config schema IDs, allowed targets and selectors, input component, config editor component, overlay renderer interface, validators, aggregation rule ID.
  - The registry resolves `id@major` refs.
- **Built-in plugin packages**, descriptor and catalog data only (ingest comes in WP-22, viewers in WP-23):
  - `plugins/modality-volume` (`ygg.volume@1`: CT, MRI, CBCT, PET/CT; DICOM, NIfTI, NRRD);
  - `plugins/modality-image2d` (`ygg.image2d@1`: projection radiography and photos; DICOM, PNG, JPEG);
  - `plugins/modality-forms` (`ygg.forms@1`).
  - Each descriptor is a JSON file validated against `specs`. The de-identification option catalog (IDs, labels, defaults) lives with them.
- **Server rule 3:** `ygg_api.projects.manifests.rule_problems` checks modality entries (formats, de-identification profile and options, layout, hanging protocol) and series-, asset- and region-level task types against the built-in descriptors, read from the plugin packages at runtime as `contracts.py` reads `specs/`. Unknown non-`ygg` plugins are left alone.
- **Annotation-type registrations** for all ten MVP types (schema IDs, targets, selectors), without components: WP-13b adds the classification and value components, WP-27 and WP-28 the geometry and labelmap tools.
- **Payload rules** from `specs/README.md` (annotation rules 1–3) as client-side validators.
- **Standalone validators:** Ajv compiles validators with `new Function`, which a CSP without `'unsafe-eval'` forbids. Switch `specs/src/validate.ts` to Ajv standalone code emitted by `make gen`; the exported API stays the same (WP-01 follow-up, moved here from WP-36 because runtime validation enters the app now).
- **Show-if evaluator** for the condition AST in `specs/README.md`, including the "nearest ancestor" scope and the hidden-task rules.

## Out of scope

- UI components, `FieldRenderer` (WP-13b).
- Geometry and labelmap tools (WP-27, WP-28); modality ingest and viewers (WP-22–WP-24).
- Client-side manifest rules for the wizard (WP-15).

## Design notes

- Built-in plugins use exactly the public contract; there are no private shortcuts (spec §1).
- Descriptors are JSON, not TS objects, so the API can read the built-in ones (`docs/architecture.md` §3). The API image must ship them next to `specs/` (WP-36).

## Acceptance

- Unit tests for registry resolution, the payload validators and the show-if evaluator.
- The fixture suites still pass with the standalone validators, and `make gen` is drift-free.
- API tests for rule 3, including the four templates and the seed manifest.
- `make check` is green.

## Handoff notes

**What exists**

- **`packages/plugin-api`** (`@yggdrasil/plugin-api`):
  - `annotation-type.ts`: `AnnotationTypePlugin<Body, Config>` (`id`, `version`, English `name`, `body`/`config` as `SchemaCheck`s, `levels`, `selector: SelectorRule`, `validate(body, config)`, `conditionValue(body)`, `aggregation`, optional `input`, `configEditor`, `overlay`), plus `specsSchema(id)`, which wraps a `@yggdrasil/specs` schema as a `SchemaCheck`. Third-party types bring their own precompiled validators the same way.
  - `modality.ts`: `ModalityPlugin` (`descriptor`, `deid: DeidCatalog`, `accept: AcceptRule[]`, `ingest: () => Worker` serving an `IngestPipeline`, `viewers` by layout ID, `exporters` as a placeholder), `FileProbe`, `IngestedSeries`, `ViewerProps`.
  - `registry.ts`: `PluginRegistry` with `registerModality` (validates the descriptor and requires a de-identification catalog that labels exactly `descriptor.deid`), `registerAnnotationType` (checks ID, semver and levels), `modality(ref)`, `annotationType(ref)`, both lists. Refs resolve as `id@<major of version>`; a second plugin for one ref throws. `refs.ts` has `parsePluginRef` and `pluginRef`.
  - `payload.ts`: `validatePayload(type, payload, config)` returns `{ ok, value }` or `{ ok: false, problems: [{ pointer, code, detail? }] }` for annotation rules 1–3: payload and body schemas (`schema`), the type's config checks, the selector rule (`selector-required`, `selector-space`, `selector-geometry`) and `geometryProblems` (`box-inverted`, `ring-open`, `polygon-not-planar`, tolerance 1e-6 of the extent). Pointers are into the payload; codes are stable, for the UI to map to messages.
  - `show-if.ts`: `evaluateCondition(condition, value)` and `ShowIf(items, answer)` with `visible(id, path)` and `required(id, path)`. `path` is a `TargetPath` (`patient`, `study`, `series`, `asset`, `annotation`); each item's level picks its target, a ref reads the nearest ancestor at the referenced level (never a deeper one), form fields count as patient-level, and the caller's `answer(id, target)` returns the current reader's `conditionValue`.
- **Built-in plugins** (descriptor and registration only):
  - `plugins/modality-{volume,image2d,forms}`: `descriptor.json` (validated at registration and by the API) and `deid.json` (labels, descriptions, defaults); exports `volume`, `image2d`, `forms`. Volume and image2d list all ten MVP types in `annotationTypes` (the templates put classification and value tasks at series and asset level); forms lists none.
  - `plugins/annotation-classification` (`singleChoice`, `multipleChoice`, `yesNo`, `ordinalScale`, `classificationTypes`), `annotation-values` (`numberValue`, `textValue`), `annotation-geometry` (`point`, `box`, `polygon`), `annotation-segmentation` (`labelmap`). Codes: `unknown-option`, `unknown-level`, `unknown-label`, `too-few`, `too-many`, `below-minimum`, `above-maximum`, `not-integer`, `too-long`, `duplicate-value`, `duplicate-label`. Aggregation IDs: `majority-vote`, `median`, `staple`, `none`.
- **Standalone validators:** `specs/scripts/gen.ts` emits `specs/src/generated/validators.ts` (Ajv standalone ESM; `inlineRefs: false` shares one function per definition). `validate()` keeps its API; JSON-pointer fragments now select **top-level** `$defs` only. A test fails on `new Function`, `eval` or `require` in the generated code. A Vite production build of it gives the same verdicts (~47 KB gzipped).
- **Server rule 3:** `contracts.modality_descriptors()` loads `plugins/modality-*/descriptor.json` by `id@major` (schema-checked, cached); `contracts.builtin_annotation_type(ref)` checks `specs/types/`. `manifests._plugin_ids` adds `plugin-id` (format, profile, option, layout or hanging protocol not in the descriptor; a series-, asset- or region-level `ygg` type not in `annotationTypes`) and `unknown-plugin` (a `ygg` modality or type ref with no built-in). Non-`ygg` plugins and types are left alone.

**Deviations and decisions**

- **`specs/README.md` clarifications** (no schema change, "Unreleased" in its changelog): a hidden task counts as unanswered in other conditions, so hiding cascades; rule 3 says `ygg` refs must name built-ins and that a region task's modality is its `regionOf` task's.
- **De-identification catalog:** image2d also offers the three DICOM options (its DICOM radiographs need them); every option defaults to off, so admins opt in to retaining data. Hanging protocols kept from the fixture (`single`, `t1-t1c-t2-flair` on volume); image2d has none.
- **Plugin text is English** in the descriptors, catalogs and `name` fields, as the descriptor schema prescribes ("the plugin supplies translations"); it does not go through the web app's FormatJS catalog.
- The `spec-11-excerpt` manifest fixture is schema-valid but fails rule 3 (`ygg.mri@1`); the API test asserts that instead of accepting it.
- CI: `ci-api` now also runs on `plugins/modality-*/**`.

**Follow-ups**

- **WP-15/16/20:** nothing assembles a registry of the built-ins yet; create one in `apps/web` (for example `src/plugins.ts`) from the seven plugin packages. WP-16 shows plugin names and catalog labels as plugin-supplied English text.
- **WP-20/21/22/23/27:** `ViewerProps`, `IngestPipeline`/`IngestedSeries`, `AcceptRule` and `OverlayRenderer` are first drafts at the edges of their WPs; refine them there.
- **WP-36:** ship `plugins/modality-*/` (descriptor and catalog JSON) next to `specs/` in the API image; the CSP needs no `'unsafe-eval'` for validation.
- **Release:** tag the next `specs-v1.x` with the README clarifications when another contract change lands.

**Gotchas**

- Registering a plugin that does not match the contract throws at load time, by design.
- `validatePayload` throws if the task config is invalid: pass the config from the manifest version the task ref names.
- `ShowIf` evaluates fresh on every call; build a new instance when answers change.
