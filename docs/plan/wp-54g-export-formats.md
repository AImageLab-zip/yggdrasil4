# WP-54g · Export VI: tables, NIfTI labelmaps, the full dataset card, guides and legal texts

- **Status:** todo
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

*Written by the session that executes this WP.*
