# WP-01 · Contracts v1

- **Status:** done-with-followups
- **Phase:** 0 — Foundations
- **Depends on:** WP-00
- **Spec:**
  - §1 (principles 1, 3, 5, 7), §4, §5 (modality contract), §6 (envelope, types, selectors, lifecycle);
  - §10 (descriptor, job lifecycle), §11 (manifest excerpt), §15 (public contracts), §18 (MVP rules);
  - `docs/architecture.md` §3, §11, §14.

## Goal

Publish the public contracts as versioned JSON Schemas in `specs/`, with fixtures, generated TS types and validators in TS and Python. Every later WP then implements against fixed shapes ("build the public contracts first", spec §18).

## Scope

- **Package `specs/`** (`@yggdrasil/specs`):
  - `package.json`, `tsconfig.json`, `src/index.ts` exporting the generated types and validators;
  - `README.md` with ID and versioning rules.
- **Schemas** (JSON Schema 2020-12, one file per schema and major version, stable `$id` URNs such as `urn:ygg:schema:manifest:1`):
  1. **`manifest/v1`.**
     - Top level: `manifestVersion`, project-level settings, and fields marked as encrypted text.
     - `modalities`: plugin ref `ygg.<name>@<major>`, sequences, `deid` profile + options, accepted formats, default layout.
     - `structure`: timepoints, required series/sequences, clinical form fields.
     - `tasks`:
       - id, type ref, and level (`patient | study | series | asset | region`);
       - modality binding and labels (id, name, colour, optional ontology code, guideline text);
       - options, scale or unit as the type requires;
       - required, readers, review (`none | reviewer | adjudicator`), show-if.
     - `processors`: id, trigger `manual | on-upload`, access `per-job | full-project`.
     - `guides`.
  2. **`annotation/envelope-v1`.** Server-visible fields per §6: id, task ref, type ref, target ids, provenance, status (incl. `proposal`), revision, manifest version, timestamps. Plus a separate **encrypted payload** schema (`body` + `selector`), which only clients validate.
  3. **`annotation/selectors-v1`.**
     - `pixel` (2D + frame index), `voxel` and `patient-LPS` (with frame of reference).
     - GeoJSON-style geometry: Point, Polygon, and an explicit box representation.
  4. **`geometry/volume-v1`** (schema and/or normative doc): the canonical volume geometry for DICOM series (instances sorted by ImagePositionPatient projected on the slice normal, spacing, direction cosines, LPS) and the mapping from NIfTI qform/sform. Labelmaps are `nifti+gzip`, aligned to it.
  5. **Body schemas** for the MVP types:
     - `ygg.classification.single@1`, `.multi@1`, `.boolean@1`, `.ordinal@1`;
     - `ygg.value.number@1`, `ygg.value.text@1`;
     - `ygg.geometry.point@1`, `.box@1`, `.polygon@1`;
     - `ygg.segmentation.labelmap@1`.
  6. **Task-config schemas**, one per type: what a manifest task of that type may set. WP-13 and WP-16 build forms from them.
  7. **`modality/descriptor-v1`:** id@version, name, category, coordinate spaces, accepted formats, de-id option ids, compatible annotation types.
  8. **`processor/descriptor-v1`** (§10: inputs, outputs, parameters as a JSON Schema, triggers, access).
  9. **`processor/api-v1.md` + payload schemas:** the HTTP contract for registration, claim (lease), heartbeat, progress/log lines, output upload slots, results, complete and fail, with request and response schemas. WP-29 implements it; G1 freezes it.
- **Fixtures** in `specs/fixtures/<schema>/{valid,invalid}/*.json` for every schema. Invalid fixtures are named after the rule they break.
- **Starter templates** in `specs/templates/`: brain-tumour MRI segmentation, dental CBCT, dermatology photo classification, forms-only. All must validate.
- **Codegen:** `make gen` (new target) runs json-schema-to-typescript into `specs/src/generated/` (committed, deterministic). Ajv 2020 validators in `specs/src/validate.ts`.
- **Python parity:** `specs/tests/test_fixtures.py` validates every fixture with `jsonschema` (add it to the root dev group and to pytest `testpaths`) and asserts the same verdict the TS suite expects.
- **CI:** a `make gen && git diff --exit-code` step in the `web` workflow.

## Out of scope

- Server-side use of the schemas (WP-09).
- UI (WP-13, WP-16).
- YGG1 formats (WP-02, WP-03).
- Attachment, voice and other non-MVP types (Phase 2).

## Design notes

- JSON Schema is the only source of truth. Generated files live under `generated/`, which Biome ignores.
- **Show-if conditions** are a small declarative AST (`eq`, `in`, `and`, `or`, `not` over other task values), never expression strings.
- **Clinical form fields reuse the annotation-type vocabulary** (type ref + task config), so one renderer serves forms and task panels (WP-13).
- **Labels:** IDs are stable and names may change. Default colours come from the 12-colour label palette in spec §17.
- **Task refs** follow the spec example `tumor-seg@3`, meaning task id @ manifest version.
- **Encrypted manifest text:** choose a representation (for example `{ "enc": "<base64 YGG1 small object>" }`) and document it. The crypto itself is WP-02.

## Acceptance

- `make gen` on a clean tree produces no diff, and the CI drift check is in place.
- The TS fixture suite (`pnpm --filter @yggdrasil/specs test`) and `uv run pytest specs` both pass with identical verdicts.
- All four templates validate. The §6 envelope example and the §11 manifest excerpt, adapted to v1, validate.
- `make check` is green.

## Handoff notes

**What exists**

- **`specs/`** (`@yggdrasil/specs`).
  - **Schemas:**
    - `common/v1` (shared `$defs`: UUIDv7, timestamps, IDs, refs, colours, base64, encrypted text, labels, options, the show-if AST, targets, sealed payloads, signed records);
    - `manifest/v1`;
    - `annotation/{envelope,payload,selectors}-v1`;
    - `geometry/volume-v1` with the normative `geometry/volume-v1.md`;
    - `types/<type id>/{body,config}-v1` for the 10 MVP types;
    - `modality/descriptor-v1` and `processor/descriptor-v1`;
    - `processor/api/*-v1` (21 payloads) with the normative `processor/api-v1.md`.
  - **`README.md`:** ID and versioning rules, portable-pattern rules, the encrypted-text representation, show-if semantics, and the **rules beyond JSON Schema** that validators must also check.
  - **`fixtures/<schema path>/{valid,invalid}/`:** 233 fixtures; every invalid one fails for the rule in its name. **`templates/`:** brain-tumour MRI, dental CBCT, dermatology photo, forms-only.
  - **`src/`:** `index.ts` exports the generated types, `schemas` (by `$id`), `validate(id, data)` (Ajv 2020, typed by `$id`, JSON-pointer fragments allowed) and `typeSchemaId(typeRef, "body" | "config")`. `src/generated/{types,schemas}.ts` come from `scripts/gen.ts`.
  - **Tests:** `tests/fixtures.test.ts` (Vitest) and `tests/test_fixtures.py` (pytest, `jsonschema` + `referencing`) validate every fixture and template with the same expected verdicts. The TS suite also fails if a document schema lacks valid or invalid fixtures.
- **CI:** the `web` workflow runs `make gen` and then `git add --intent-to-add . && git diff --exit-code`. The `api` workflow already runs `uv run pytest`, which now includes `specs/tests`.

**Commands**

- `make gen` (new): runs `node specs/scripts/gen.ts`.
- `pnpm --filter @yggdrasil/specs test` and `uv run pytest specs`.

**Decisions and deviations from the WP text**

- **Manifest version:** the envelope carries it inside the task ref (`tumor-seg@3`), as the design note says. There is no separate `manifestVersion` field.
- **Task config:** type-specific settings live in `task.config`, with the same layout for clinical form fields. `manifest/v1` checks `config` of the 10 built-in types with `if`/`then` on `type`; other types' configs are left to their plugin. `typeSchemaId` maps a type ref to its schemas.
- **Spec §6 example, adapted:**
  - `target` is `{ kind, id }`;
  - body and selector moved to the encrypted payload;
  - the labelmap body is `{ mask: { asset, encoding: "nifti+gzip" }, segments: [{ value, label }] }` instead of `labels: [...]`;
  - provenance gains `parametersHash`, required for processors;
  - an optional `modified`.
- **Spec §11 excerpt, adapted:**
  - modality entries have an `id`;
  - sequences, timepoints, options and labels are `{ id, name }` objects (labels also carry `color`);
  - `requiredSeries` entries bind to a modality entry;
  - tasks have a `name` and a `config`;
  - processor entries require `access` and may bind descriptor `outputs` to tasks.
- **Region level:** a `region`-level task names its geometry or segmentation task in `regionOf`; its annotations target `{ kind: "annotation" }`.
- **Coordinates:** in pixel and voxel space, integer coordinates are pixel or voxel centres (`volume-v1.md` §1).
- **Encrypted manifest text:** `{ enc, id, epoch }` in key mode `derived`. Any `Name` or `Text` field may hold it.
- **Processor API scope.** It goes beyond the WP list where the lease needed it:
  - a context endpoint (manifest, epoch record, wraps for full-project access);
  - the signed log, for following admin changes;
  - member-side registration, token rotation and revocation, job creation and cancel;
  - lease IDs fence every call;
  - three lease expiries make a job `expired`.
- **Ajv** runs with `strict: true` except `strictTypes` and `strictRequired`, which reject the ordinary `if`/`then` pattern.
- **`tsconfig.base.json`** now sets `allowImportingTsExtensions`, so packages import with `.ts` extensions and Node can run them; `docs/architecture.md` §2 records it.

**Follow-ups**

- **WP-09:**
  - Load the schemas into a `referencing.Registry` as `specs/tests/test_fixtures.py` does. Ship `specs/**/*.schema.json` with the API (Docker context) or read them from the repository root.
  - Implement the manifest rules in "Rules beyond JSON Schema" of `specs/README.md`: unique IDs, references, show-if cycles, bounds, version increments.
  - Python has no generated types, so decide whether a small importable loader module is worth adding.
- **WP-13:**
  - The built-in descriptors and the de-identification catalog must define the IDs the templates use: formats `dicom`, `nifti`, `nrrd`, `png`, `jpeg`; profiles `ps3.15-basic`, `strip-metadata`; options `retain-long-modified-dates`, `retain-patient-chars`, `clean-descriptors`; layouts `mpr`, `stack`, `mpr-3d`, `single`. `fixtures/modality/descriptor-v1/valid/ygg.*.json` are a starting point. If WP-13 picks other IDs, update the templates in the same PR.
  - Implement the show-if evaluator and the client-side manifest and payload rules from the README.
- **WP-25:** the annotation rules (body IDs exist in the task config, selector geometry matches the type).
- **WP-29:** implement `processor/api-v1.md` as written, including the problem types, lease fencing, idempotent logs and results, and the state machine.
- **WP-04:** when OpenAPI generation joins `make gen`, the `web` CI job (which has no uv) runs `make gen` too. Install uv there or split the target.
- **WP-36:** Ajv compiles validators at runtime (`new Function`). If the CSP forbids `unsafe-eval`, switch `validate.ts` to Ajv standalone code emitted by `make gen`; the exported API need not change.
- **G1:** decide spec §18's open question (encrypt label names by default?). The schema already allows either.

**Gotchas**

- **Generator.** json-schema-to-typescript cannot resolve `urn:` refs, and it names every annotated `$ref` as a new type. `scripts/gen.ts` therefore hoists every titled node into one bundle and turns annotated refs into `tsType`. Give every object worth a TS name a **unique `title`**: `make gen` fails on duplicate titles and on any generated type without one.
- **Regex parity.** Python's `$` matches before a trailing newline, so patterns end in `$(?!\n)`. The `task-id-trailing-newline` fixture guards this. Use `[0-9]`, never `\d`, `\w` or `\s`.
- **No `format`:** every validator then agrees without format checkers.
- **JSON imports:** generated code imports schema JSON with `with { type: "json" }` (needed by Node; Vite accepts it).
- **Biome formats the schema and fixture JSON.** Keep small objects on one line or `pnpm fmt` rewrites them.
