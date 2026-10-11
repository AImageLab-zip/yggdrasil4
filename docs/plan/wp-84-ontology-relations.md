# WP-84 · Ontology terms, relations and attachments

- **Status:** done-with-followups
- **Phase:** 2 (item 13, [later-phases.md](later-phases.md))
- **Depends on:** WP-83
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 13 and the owner's decisions there first)

## Goal

Annotations can carry coded terms, refer to each other, and attach files.

## Scope

- Ontology term task type: labels or answers coded with SNOMED CT, RadLex or a project's own code list (code, scheme, meaning), searchable picker.
- Relations: a task that links two annotations (e.g. lesion A is the same as lesion B at a later timepoint), with a typed relation.
- Attachments: a task type that attaches a file (PDF, report, archive) to a patient, study or series, encrypted like any asset and never parsed.
- Export of all three in the native layout and tables.

## Out of scope

Ontology servers; terminology licensing.

## Acceptance

- E2E: code a finding, relate two shapes across timepoints, attach a PDF; reload and export.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists now** (architecture §22 is the design record)

- **Contracts (specs 1.8.0, additive):** `types/ygg.ontology.term` (config: a code list `terms` of ID, meaning, required `OntologyCode`, guideline; `multiple`; body: `terms`), `types/ygg.relation.link` (config: `relations` with optional code and `symmetric`, optional `tasks`; body: `links` of `relation`, `from`, `to`; patient and study levels), `types/ygg.attachment.file` (config: optional `mediaTypes`, `maxFiles`; body: `files` of `asset`, `name`, `mediaType`, `size`). Manifest rule 1 covers `terms` and `relations`, rule 2 a relation task's `tasks` (TS `specs/src/rules.ts`, Python `projects/manifests.py`, fixture `2-references.json`). Both image modality descriptors list the ontology and attachment types. `export/native-v1.md` §3, §5, §7; `ygg1/README.md` §4.1: an attachment's `parentId` may be its study or patient.
- **Plugin** `plugins/annotation-references` (`@yggdrasil/annotation-references`, registered in `apps/web/src/plugins.ts`): the three types with validators, references, guidelines, consensus (terms by majority) and agreement (terms as a set); `ontology.tsx` (searchable picker, fully controlled `ComboBox` that matches every word against meaning, code and system; config editor with paste import `parseTerms`), `relation.tsx` (links list and add row; editor), `attachment.tsx` (file list with download and remove, `FileTrigger`; editor), `files.ts` (media types, safe names, sizes).
- **plugin-api:** `services.ts`: `AnnotationServicesContext`/`useAnnotationServices` (`linkable`, `attach`, `download`), `LinkableAnnotation`, `StoredFile`; the test harness's `renderInput` takes `services` and `disabled`. `@yggdrasil/ui` `ComboBox` now forwards `items` to React Aria's combo box (controlled items, no filtering).
- **API:** migration `0031_attachment_parents` (`assets.study_id`, `assets.patient_id`, nullable `series_id`, checks `one_parent` and `source_in_series`); asset slots take exactly one of `seriesId`, `studyId`, `patientId` (non-series only for derived assets), `AssetOut` gains `studyId`/`patientId`; `annotations.service.check_assets` files a derived asset under the target (series, else study, else patient); patient and study deletion tombstone their attachments; retention keeps a study or patient an asset names; `Asset.parent_id` feeds the processor and export leases; the console's storage shares count attachments of studies and patients under modality "". Tests: `apps/api/tests/test_attachments.py`.
- **Web:** `annotate/references.ts` (`linkableAnnotations`, `attachFile` with the stale-epoch retry, `downloadFile`), `data/save.ts` (`saveToDevice`: File System Access dialog, else a `data:` URL; no Blob), `upload/sealing.ts` `sealAssetSource` takes an `AssetParent`; the task panel provides the services (patient annotations refetched when the open item changes while the manifest has relation tasks) and each annotate section its `attach`; `data/verify.ts` `parentColumn` of an asset is its series, study or patient; export and processor grants accept an attachment's study or patient parent; the wizard's initial configs and show-if value kinds know terms; clinical form fields exclude relations and attachments; guide texts `guide.task.{ontology,relation,attachment}`.
- **SDK export worker:** table columns (`term`/`terms` with name, system and code; `links.count`/`links`; `files.count`/`files` with archive paths), attachment suffixes from a fixed media-type table, motivations `classifying`/`linking`, an asset metadata document names `study`/`patient` for such attachments.

**Verification**

- `make check`: green (lint, typecheck, every Vitest suite, pytest 1644 passed and 8 skipped); `make gen`: no drift.
- New tests: `plugins/annotation-references/tests/{types,components}.test.*` (validators, consensus, imports, media types; picker search by code and meaning, several terms, links with services, attachments with a mocked host, editors, axe), `apps/web/src/annotate/references.test.ts`, `guides/generate.test.ts` (the three steps), `apps/api/tests/test_attachments.py` (publish, levels, parents, filing rules, cascades), SDK `test_reference_types_columns`.
- `e2e/references.spec.ts` (2 tests): a finding coded by searching `RID38`, a lesion point on each of two timepoints linked "same lesion as" from the patient, a PDF attached to the baseline study; autosaved and on the server (the file decrypts byte for byte), kept after a reload, downloaded through the save dialog stand-in, axe on the workspace; an export through the bundled worker whose tables hold the term's code, the link and the file's path and whose archive holds the PDF unchanged.
- `make e2e`: 166 passed, 3 skipped (opt-in).

**Deviations and decisions**

- **One relation annotation per reader and target holds all their links** (not one per link), so the one-annotation-per-slot rule and autosave work unchanged.
- **Attachments of studies and patients are filed under those rows** (new asset columns) rather than under a series, which a patient may not have.
- **No in-browser preview:** a preview needs a Blob or object URL (forbidden for plaintext); files are downloaded through the save dialog or a `data:` URL, as the mapping file.
- **The link tool lives in the task panel** (pick from, relation, to), not in the viewer.
- No new API operation, so no authz sweep gate; no new route, so no a11y route.

**Follow-ups**

- A viewer-side link tool (click the two shapes) and drawing links on the images.
- Processors returning attachments of a patient or study (their outputs are filed under a series today); previews of common formats without plaintext Blobs.
- Agreement statistics treat terms as a set even for single-term tasks; relations and attachments have no agreement.
- Italian texts of the new messages (WP-80).

**Gotchas**

- React Aria's combo box: a controlled `inputValue` must change in the same update as the pick, and a `null` selection while typing must keep the typed text (`TermPicker`), or the list reopens or the text clears.
- UUIDv7s made in the same millisecond are not ordered: shapes are numbered by ID order, which follows creation only across milliseconds.
