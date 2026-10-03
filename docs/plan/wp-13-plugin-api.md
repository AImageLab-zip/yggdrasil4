# WP-13 · Plugin API, catalog and validators

- **Status:** todo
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

_To be written by the session that executes this WP._
