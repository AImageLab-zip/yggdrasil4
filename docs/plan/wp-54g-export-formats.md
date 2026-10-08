# WP-54g · Export VI: tables, NIfTI labelmaps, the full dataset card, guides and legal texts

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (3b. Export)
- **Depends on:** WP-54f
- **Spec:** §4 (what export metadata the server keeps), §6, §14 (formats, dataset card), §16 (privacy notice, terms), §17 (attribution); `specs/geometry/volume-v1.md`; `docs/architecture.md` §11, §12 (labelmaps in the SDK), §18

## Goal

Exports carry the formats spec §14 promises for the first release: tables for classifications and form answers, NIfTI labelmaps restricted to the chosen labels, and a complete dataset card; users and self-hosters find export explained in the docs and the legal drafts.

## Inputs from earlier WPs

- **WP-54d:** the native layout (`specs/export/native-v1.md`), the worker's format registry and descriptor (`formats`), the dataset card skeleton; labelmaps exported as stored.
- **WP-54f:** the Export page's format options and card text field.
- **Owner decisions after WP-54f** (its handoff notes): a link may be protected with a code (`X-Ygg-Link-Code`; the user guide and privacy notice should say what is recorded: refused codes are audited per network and hour, never the code), and the hosting server's export worker runs by default and on the hosted service (the terms of use and privacy notice drafts should say the operator can see exports while they are packaged).
- **SDK** (WP-30, WP-63): `yggdrasil_processor.volumes` (series on their canonical geometry; NIfTI, DICOM), `labelmap.write_labelmap` and the labelmap format of `specs/geometry/volume-v1`.
- **WP-54:** the terms of use and privacy notice drafts on the docs site.

## Scope

- **Tables** (`tables/`): one CSV per classification or value task and one for clinical form answers, a row per annotation (or per entity for forms) with the target IDs, the task, reader, status, revision and the answer columns (options by ID and name; multi-choice as one column per option); optional Parquet (`pyarrow` in the `export` extra, or a separate extra; record) and JSON Lines with the same columns. Geometry annotations (points, boxes, polygons) as CSV and JSON in the volume coordinates of `specs/geometry/volume-v1`.
- **NIfTI labelmaps** (`labelmaps/`): each exported labelmap as `.nii.gz` on its series' geometry, keeping only the selected labels (others set to 0) with a JSON sidecar mapping values to label IDs and names; streamed per volume, with a memory bound recorded.
- **Dataset card:** complete per spec §14: counts per level, modality and site; de-identification profiles and options with tool versions; the annotation protocol (tasks, labels with descriptions, guidelines when granted, review rules and statuses exported); the licence; how to cite and the "Yggdrasil by AImageLab" attribution (spec §17); the export's parameters and what was left out. Markdown and JSON, both validated (JSON against a schema in `specs/export/`).
- **Docs:** a user guide on the docs site (export workers and their trade-off, selecting, the disclosure, links, expiry, revocation, resuming downloads, multi-part archives, verifying SHA-256s); the SDK README's export section; the privacy notice draft (link downloads record time and coarse network; export archives are stored unencrypted until their expiry; the bundled worker's visibility) and the terms of use draft (the admin is responsible for the exported data and for whom they give the link), both still marked draft.
- **Spec and arch:** §14's first-release formats as built; arch §18.

## Out of scope

DICOM SEG/SR and dataset layouts (Phase 2 exporter plugins, `later-phases.md` item 4). Re-importing a native export.

## Acceptance

- Worker tests: an export of a project with single, multi, boolean, ordinal, number and text tasks and a clinical form yields CSVs whose rows and columns match the stored answers; Parquet and JSON Lines read back equal to the CSV (when enabled).
- A labelmap with labels 1–3 exported with label 2 only: the NIfTI holds only 0 and 2, its affine matches the series geometry (checked with nibabel against the viewer's geometry fixture), and the sidecar names label 2.
- The dataset card validates against its schema, names the counts, profiles, protocol, licence and attribution, and `dataset-card.md` renders the same facts.
- E2E: the `export.spec.ts` archive contains the table and the card with the selected task only.
- The landing build and link check pass with the new guide; `make check` and `make e2e` are green; `make gen` has no drift.

## Handoff notes

**What exists**

- **SDK** (`sdk/python-processor/src/yggdrasil_processor/export/`):
  - `tables.py`: `Spool` (deflated JSON lines, re-readable), `answer_columns` / `answer_values` / `finish_values` per built-in type, `geometry_values` (voxel and LPS coordinates), `write_table` (CSV, JSON Lines, Parquet into a zip entry, yielding between batches so the worker drains its sink).
  - `labelmaps.py`: `restrict(data, keep, geometry)`: a `nifti+gzip` mask inflated in 4 MiB windows, values outside `keep` set to 0, written with the canonical header of the series' geometry in a hand-written gzip member (same bytes as `write_labelmap`).
  - `native.py`: format IDs (`ygg-native`, `tables-csv`, `tables-jsonl`, `tables-parquet`, `nifti-labelmaps`), `Parameters.texts`, `labels_of`, `text`, `Names.parent`, the full `card_markdown` and `citation`.
  - `worker.py`: the plan spools table rows, form answers, series geometries, sites, asset series and labelmap uses; masks referenced by labelmap annotations go through `write_labelmap_asset` (native copy filtered when labels are left out, then `labelmaps/<task>/<annotation>.nii.gz` and `.json`); part 1 writes `tables/` before the card; `card()` and `excluded()` build the full card; `parameters()` requires `ygg-native`, checks formats against the descriptor and Parquet against pyarrow.
  - `labelmap.py`: `read_header`, `header_limit`, `nifti_header`, `LabelmapHeader` (split out of `read_labelmap`, behaviour unchanged).
  - Both shipped descriptors are version 0.2.0 and list the five formats. New extra `parquet` (`pyarrow>=21`, locked 25.0.1); the image (`export-worker.Dockerfile`), CI's SDK job and the workspace dev group install it; mypy ignores pyarrow's missing types.
- **API:** `EntityObject.site` on every entity input object (jobs too); `ExportLease.project.sites` (`LeaseSite`). `exports.instance.runs_descriptor` and `is_stale`: a `bundled` registration whose descriptor is not the announced one is stale (announcement cancels its unfinished exports, claims skip it, instance-token calls answer `export-worker-stale`, the registration count of the announcement counts live ones).
- **Web:** `wizard/text.ts` `exportTexts` (opened names of the selected tasks, their options and labels and the clinical form; guidelines with "Include the project's protocol and the labels' guidelines"); `form.ts` `parametersOf(form, protocol, texts)` and default formats `ygg-native`, `tables-csv`, `nifti-labelmaps`; `NewExport.tsx` names the formats (`export.format.*`), keeps `ygg-native` ticked and disabled, passes the texts; the stale message covers a new version.
- **Contracts** (Unreleased in `specs/README.md`): `native-v1.md` §1, §2, §3, §5, §6 (card) and new §7 (tables) and §8 (labelmaps); `parameters-v1` `texts`; `dataset-card-v1` (`formats`, `names`, `sites`, `excluded`, `citation` required; task `level`, `readers`, `review`, `unit`, `options`; `$defs/term`); `manifest-v1` roles `table`, `labelmap`; `export/api/lease-v1` `project.sites`; `processor/api/lease-v1` entity `site`; fixtures updated, `parameters-v1/invalid/text-not-uuid.json` new. `api-v1.md` and `processor/api-v1.md` mention the sites.
- **Docs:** `apps/landing/src/content/docs/docs/export.mdx` (sidebar "Exporting data", linked from the docs index and the install guide): workers and their trade-off, selection, options, disclosure, archive layout, the card, links, codes, expiry, revocation, curl with resume, multi-part archives, checking SHA-256s. Privacy notice draft (archives unencrypted until expiry and never in backups, the bundled worker's visibility, download records, link holders as recipients, retention rows), terms of use draft ("Exports" under §4: operator visibility, the admin's responsibility for the data and the link), both still drafts. SDK README (formats, the `parquet` extra, re-registering after an upgrade). Spec §14 (first-release formats as built, the card), arch §18 ("As built in WP-54g"), release notes (re-registration), `docs/plan/README.md` (owner's action on the hosted worker's terms).
- **Tests:** `sdk/python-processor/tests/test_export_formats.py` (8): every built-in classification and value type plus a clinical form, CSV = JSON Lines = Parquet; geometry in voxel and LPS coordinates (a patient-LPS box converted, a pixel polygon on an asset); a labelmap with labels 1–3 exported with label 2 only (nibabel: only 0 and 2, the affine equal to the oblique-MRI geometry fixture's RAS affine, sform = qform; sidecar; native mask and segments filtered); the card validated and its facts in `dataset-card.md`; tables only when asked and native masks untouched without a label selection; `ygg-native` required, unknown formats refused; `restrict` refusing another geometry and filtering `uint16` in windows. `fake_export_api.py` serves sites and a custom manifest. `apps/api/tests/test_export_deployments.py::test_an_upgraded_worker_makes_registrations_stale`; `test_export_worker.py` checks the card's sites, exclusions and citation on the real stack. `e2e/export.spec.ts`: a second task (`grade`, annotated and accepted on every series) left out; the archive's only table is `tables/tasks/lesion.csv` with exactly the two expected tumour rows, the card's protocol lists `lesion` only with label `tumour`, and `excluded` names `grade` and `edema`. `export.test.ts`: `exportTexts` and the parameters' `texts`.

**Verification** (this session)

- `make check`: green (pytest 1257 passed, 7 skipped; web 391 with the messages check and `tours.test.ts`; specs, crypto, SDK, lint, typecheck, workflow check).
- `make gen`: no drift after the final commit (it regenerated `openapi.json`, `schema.d.ts` and the specs' types and validators, committed).
- SDK suite: 455 passed (the 4 GiB test skipped with `YGG_SKIP_4GIB=1` locally; it runs in CI); `test_export_formats.py` 8 passed.
- `make e2e` on a fresh `ygg_e2e`: 108 passed, 2 skipped, 1 failed: `projects.spec.ts` "guides: first-run offers …" (a tour step's text not yet rendered), unrelated to export; it passed when run again alone. `export.spec.ts` passed with the new table and card checks.
- Landing: `pnpm --filter @yggdrasil/landing test` (build and link check: 604 links, none broken) and `… a11y` (11 pages × light, dark, phone: no violations; two tables of the guide became lists for the phone width).
- `make images` (the export worker image with pyarrow, checked at build) and `make smoke`: green (20 passed; hardening, the bundled worker announcing the new descriptor, the scripted three-part protected and one-part curl exports, `e2e-prod/export.spec.ts`).

**Deviations and decisions**

- **Format IDs** `tables-csv`, `tables-jsonl`, `tables-parquet`, `nifti-labelmaps`, beside `ygg-native`, which every export must list (the worker fails otherwise; the form keeps it ticked). A table is written in each chosen table format.
- **pyarrow in a separate `parquet` extra** (the WP left it open): CSV and JSON Lines need nothing, and pyarrow is about 40 MB; the shipped descriptor still lists `tables-parquet`, and a worker without pyarrow fails such an export with an install hint. The bundled image has it.
- **Tables layout:** `tables/tasks/<task>.<ext>` and `tables/clinical-form.<ext>` (a task named `clinical-form` cannot collide). Labelmap tasks get no table (their files and sidecars carry everything). Unknown (plugin) types get a `body` JSON column. Geometry is in its own columns (`coordinates`, `lps` as JSON in CSV and Parquet, arrays in JSON Lines) rather than one column per coordinate, since points, boxes and polygons differ in shape.
- **Native masks are filtered** when a labelmap task's selection leaves labels out, and the annotation's `segments` with them (arch §18 says why); without a label selection the mask stays byte for byte as stored.
- **Project texts travel in the parameters** (`texts`), not as inputs (WP-54d expected inputs): the worker cannot open manifest text, a new input kind would need a server grant path, and the parameters are already sealed and granted. Guidelines go only with "Include the project's protocol …" ("guidelines when granted"). Texts are collected from the current published manifest; older versions' encrypted texts with other IDs show their IDs.
- **Sites** needed two additive server fields (lease `project.sites`, entity `site`); no new column, all plaintext already (spec §4).
- **An upgraded bundled worker makes registrations stale** (not in the WP): the new descriptor would otherwise break every bundled registration silently. Institution-run workers are re-registered by hand (README, release notes).
- **The recovery test of WP-54d compared parts byte for byte across two exports**; their entries carry each export's creation time in DOS two-second steps, so it failed when the exports straddled a step (about one run in four here; the two zips differed only in their entries' times, and the test exports `ygg-native` only, which this WP leaves unchanged). It now compares names, CRCs, sizes, offsets and contents; the byte-for-byte check that matters (a kept part written again for the same export) is the worker's own and is unchanged.
- **Memory bound recorded** (arch §18): a labelmap costs about twice its mask's compressed size plus 8 MiB; tables are spooled deflated (tens of bytes per row) and written in batches.

**Follow-ups**

- The clinical form table uses the latest exported manifest version's form; answers to fields removed since appear only in `data/…/patient.json`.
- Encrypted names of older manifest versions with other `EncryptedText` IDs appear as IDs (the client opens the current manifest's texts only).
- Parquet output depends on the pyarrow version (`created_by`); tables live only in part 1, which is never kept across leases unless every part is, so resuming is not affected.
- WP-55 (region-level tasks): their tables resolve the ancestry through the target annotation; worth an E2E once region tasks exist.

**Gotchas**

- `fake_export_api.FakeExportApi` takes `manifest_document` and `sites`; `test_export_formats.py` imports helpers from `test_export.py`.
- Registering the bundled worker after this change needs the new descriptor bytes: E2E and smoke register from `GET /v1/export-worker`, so they follow automatically.
