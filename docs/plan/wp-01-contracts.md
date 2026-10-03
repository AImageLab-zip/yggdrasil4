# WP-01 · Contracts v1

- **Status:** todo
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

_To be written by the session that executes this WP._
