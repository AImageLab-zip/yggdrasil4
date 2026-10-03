# Yggdrasil public contracts (`@yggdrasil/specs`)

The formats other tools need to interoperate with Yggdrasil 4: the project manifest, annotations, annotation types, modality and processor descriptors, and the processor HTTP API. They are JSON Schemas (draft 2020-12) and are the source of truth. Code is generated from them, never the reverse.

Status: **v1, frozen** at gate G1 (tag `specs-v1.0.0`, 4 October 2026). Breaking changes now need a new major schema file; additions are minor releases (see below).

| Contract | Schema `$id` | Files |
| --- | --- | --- |
| Shared definitions | `urn:ygg:schema:common:1` | [common/v1](common/v1.schema.json) |
| Project manifest | `urn:ygg:schema:manifest:1` | [manifest/v1](manifest/v1.schema.json) |
| Annotation envelope (server-visible) | `urn:ygg:schema:annotation:envelope:1` | [annotation/envelope-v1](annotation/envelope-v1.schema.json) |
| Annotation payload (encrypted body + selector) | `urn:ygg:schema:annotation:payload:1` | [annotation/payload-v1](annotation/payload-v1.schema.json) |
| Selectors | `urn:ygg:schema:annotation:selectors:1` | [annotation/selectors-v1](annotation/selectors-v1.schema.json) |
| Volume geometry and labelmaps | `urn:ygg:schema:geometry:volume:1` | [geometry/volume-v1](geometry/volume-v1.schema.json), [normative text](geometry/volume-v1.md) |
| Annotation types: body and task config | `urn:ygg:schema:types:<type id>:{body,config}:1` | [types/](types) |
| Modality descriptor | `urn:ygg:schema:modality:descriptor:1` | [modality/descriptor-v1](modality/descriptor-v1.schema.json) |
| Processor descriptor | `urn:ygg:schema:processor:descriptor:1` | [processor/descriptor-v1](processor/descriptor-v1.schema.json) |
| Processor HTTP API | `urn:ygg:schema:processor:api:<payload>:1` | [processor/api-v1.md](processor/api-v1.md), [processor/api/](processor/api) |

The YGG1 encryption format lives in [`ygg1/`](ygg1) (WP-02, WP-03).

MVP annotation types: `ygg.classification.{single,multi,boolean,ordinal}@1`, `ygg.value.{number,text}@1`, `ygg.geometry.{point,box,polygon}@1` and `ygg.segmentation.labelmap@1`.

## Layout

```
<area>/<name>-v<major>.schema.json   a schema (or <area>/v<major>.schema.json)
fixtures/<schema path>/valid/*.json   documents that must validate
fixtures/<schema path>/invalid/*.json documents that must not; each file is named after the rule it breaks
templates/*.json                      starter project manifests (all must validate)
src/                                  TS entry point and validators; src/generated/ is written by `make gen`
tests/                                the same fixture suite in TypeScript (Vitest) and Python (pytest)
```

## Using the contracts

- **TypeScript:** `import { validate, type Manifest } from "@yggdrasil/specs"`. `validate(id, data)` returns `{ ok: true, value }` with the typed value, or `{ ok: false, errors }` with Ajv errors. A JSON pointer fragment selects a definition (`urn:ygg:schema:common:1#/$defs/uuid`). `typeSchemaId("ygg.value.number@1", "body")` gives the schema of a built-in type.
- **Python:** load every `*.schema.json` into a `referencing.Registry` keyed by `$id` and use `jsonschema.Draft202012Validator` (see `tests/test_fixtures.py`). Format assertions are not used, so no format checker is needed.
- **Anything else:** any draft 2020-12 validator with ECMA-262 regular expressions.

Both test suites validate every fixture and template and must reach the same verdicts: `pnpm --filter @yggdrasil/specs test` and `uv run pytest specs`.

## Identifiers and versions

- **`$id`** is derived from the file path: `urn:ygg:schema:` + the directories + the name + the major, joined by `:`. So `manifest/v1.schema.json` is `urn:ygg:schema:manifest:1`, and `types/ygg.value.number/body-v1.schema.json` is `urn:ygg:schema:types:ygg.value.number:body:1`. `make gen` rejects a mismatch.
- **Versioning** is semantic and per schema; the major is part of the file name and the `$id`.
  - A **breaking** change (removing or renaming a field, tightening a constraint, changing a meaning) creates a new file `<name>-v<major+1>.schema.json`. The old one stays.
  - A **minor** change (a new optional field, a new enum value, a looser constraint) edits the file in place. Consumers in this repository are updated in the same change; external readers built against an older minor may reject documents that use the new fields.
  - Releases of the whole set are tagged `specs-vX.Y.Z`. v1.0.0 is tagged at gate G1.
- **Annotation-type refs** are `<plugin id>@<major>`, for example `ygg.segmentation.labelmap@1`, and select the body and config schemas with the same major.
- **Task refs** are `<task id>@<manifest version>`, for example `tumor-seg@3`: the task as defined by that manifest version.
- **IDs** of records are lowercase UUIDv7. IDs inside a manifest (tasks, labels, options and so on) are `LocalId`s: 1–64 characters from `A–Z a–z 0–9 . _ -`, starting with a letter or digit. They are stable once data uses them; display names live in separate `name` fields.

## Conventions

- **Closed objects.** Every object sets `additionalProperties: false`, except a task's `config` and an annotation `body`, which the type's own schema closes.
- **Timestamps** are RFC 3339 in UTC with a `Z` suffix.
- **Bytes** are standard base64 with padding.
- **Colours** are `#RRGGBB` in uppercase. Default label colours come from the 12-colour label palette (spec §17).
- **Portable patterns.** Regular expressions must give the same result in ECMA-262 (Ajv, `u` flag) and in Python `re`.
  - Use ASCII classes such as `[0-9]` instead of `\d`, `\w` or `\s`, and no lookbehind or named groups.
  - Anchor with `^…$(?!\n)`. Python's `$` also matches before a final newline; the lookahead closes that gap.
- **No `format` assertions:** strings use explicit patterns, so every validator agrees.

## Encrypted manifest text

The manifest is plaintext so the server and processors can route work (spec §4). Any `Name` or `Text` field may instead be encrypted by the admin's client:

```json
{ "enc": "<base64 YGG1 small object>", "id": "<UUIDv7>", "epoch": 3 }
```

- `enc` is a YGG1 small object (specs/ygg1).
- The key is derived from the epoch secret of `epoch` and the object ID `id` (key mode `derived`). Each encrypted field has its own `id`.
- The plaintext is the UTF-8 text itself.

Clients that hold the project key show the text; the server and the admin console show a placeholder. A plain JSON string is unencrypted text.

## Show-if conditions

A task (or clinical form field) with `showIf` is shown only when its condition is true. Conditions are a small AST, never expression strings:

| Node | True when |
| --- | --- |
| `{ "op": "eq", "ref": id, "value": v }` | the referenced value equals `v`; for a multiple choice, the selection contains `v` |
| `{ "op": "in", "ref": id, "values": [v…] }` | the referenced value is one of `values`; for a multiple choice, the selection contains any of them |
| `{ "op": "and", "args": [c…] }`, `{ "op": "or", "args": [c…] }` | all or any of at least two conditions |
| `{ "op": "not", "arg": c }` | `c` is false |

- **Values compared:** the option ID (single choice), the level ID (ordinal), the boolean, the number, the text, or the set of option IDs (multiple choice).
- **Unanswered:** `eq` and `in` are false when the referenced task has no value.
- **Scope:** a task's condition refers to other tasks and a form field's condition to other form fields of the same form. The value is read on the same target, or on the target's nearest ancestor at the referenced task's level (a series-level task may depend on a patient-level one). With several readers, each reader's own answers count.
- **Hidden tasks:** while hidden, a task is not required and its existing annotations are kept but not shown.

## Rules beyond JSON Schema

Validators MUST also check these rules. The server enforces the manifest and envelope rules (WP-09, WP-25); clients also enforce the payload rules (WP-13, WP-26).

**Manifest**

1. **Unique IDs** within each list: modality entries, the sequences of one entry, timepoints, tasks, clinical form fields, processor entries, and the options, levels or labels of one task.
2. **References resolve.**
   - A task's `modality` names a modality entry; its `regionOf` names a series- or asset-level geometry or segmentation task.
   - In `requiredSeries`: `modality` names a modality entry, `sequence` one of that entry's sequences, and `timepoints` existing timepoints.
   - A processor output's `task` names a task, and `guides.tasks` keys name tasks.
   - Show-if `ref`s resolve as described above, never to the task itself, and form no cycle.
3. **Plugin IDs.** A modality entry's `formats`, `deid` profile and options, `layout` and `hangingProtocol` are IDs from its plugin descriptor. A series-, asset- or region-level task's type is among the `annotationTypes` of its modality's descriptor.
4. **Bounds:** `minSelected ≤ maxSelected ≤` the number of options, and `minimum ≤ maximum`.
5. **Versions:** each published manifest has `manifestVersion` one higher than the previous one.
6. **Orphans:** a new version must not remove a task, option, level or label that annotations use, unless they are migrated (spec §6, §11).

**Annotations**

1. **Body:** the payload `body` validates against the body schema of the envelope's `type`. The option, level and label IDs it uses exist in the task's config at the manifest version named by the task ref.
2. **Selector geometry** matches the type:
   - point: `Point`; box: `Box`; polygon: `Polygon`;
   - labelmap: a `voxel` selector without geometry (volumes) or a `pixel` selector without geometry (2D);
   - classification and value types: no selector, or one without geometry.
3. **Well-formed geometry:**
   - polygon rings are closed and a 3D polygon is planar;
   - a box has `min ≤ max` on every axis;
   - labelmap segment values and labels are unique.
4. **Provenance:** the actor is the authenticated user or processor, and processor revisions have method `automatic` or `semi-automatic`.

## Adding or changing a schema

1. Edit or add `<area>/<name>-v<major>.schema.json`. Give every object worth naming in TypeScript a unique `title`; `make gen` fails on unnamed or duplicate types.
2. Add `valid/` and `invalid/` fixtures. The suites fail if a document schema lacks either.
3. Run `make gen`, then `pnpm --filter @yggdrasil/specs test` and `uv run pytest specs`.
4. Commit the regenerated `src/generated/`. CI fails if it differs from `make gen`.

## Changelog

- **1.0.0** (4 October 2026): first version, frozen at gate G1. Planned minor additions in Phase 1: `deid/receipt-v1` (WP-17) and `data/entity-meta-v1` (WP-19).
