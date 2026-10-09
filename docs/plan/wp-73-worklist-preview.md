# WP-73 · Worklist form filters, wizard live preview, multi-sequence seed

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: ingest and de-identification)
- **Depends on:** after WP-54g (the last export WP)
- **Spec:** §11 (live viewer preview), §12 (worklist); `docs/architecture.md` §5, §11

## Goal

Members can filter the worklist by clinical-form answers, admins see their manifest in a live viewer while they edit it, and the seed exercises the multi-sequence hanging protocol.

## Inputs from earlier WPs

- WP-20: the worklist has no UI for clinical-form filters, although the index supports `FormFilter`.
- WP-15, 16, 34: spec §11's live viewer preview in the wizard is missing; WP-34 previews only the upload form and the task panel.
- WP-24: the seed has no multi-sequence study for the `t1-t1c-t2-flair` hanging protocol.

## Scope

- **Form filters:** a filter control per clinical-form field type (choice, number range, text contains) on the worklist, composed with the existing filters and kept in the URL.
- **Live preview:** the wizard's structure and tasks steps show the workspace (viewer with sample data from the seed or a bundled synthetic series, the generated task panel) for the draft manifest, updated as it changes.
- **Seed:** a synthetic MR study with T1, T1c, T2 and FLAIR series, so the hanging protocol opens in `make seed` projects and E2E.

## Out of scope

Saved worklist views.

## Acceptance

- E2E: filter the worklist by a form choice and a number range; reload keeps the filter.
- E2E: editing a task in the wizard updates the preview's panel; the preview uses no project data that is not the user's.
- E2E: the seeded MR study opens in the four-sequence layout.
- `make seed` is idempotent; `make check` and `make e2e` are green; the a11y sweep covers the preview.

## Handoff notes

**What exists**

- **Worklist clinical-form filters** (`apps/web/src/workspace/formFilters.ts`, `Worklist.tsx`):
  - `formFilterControls(manifest, registry)` gives one control per clinical form field, chosen by the field type's `conditionValue`: `choice` (types with `references` and `guidelines`: single, multiple and ordinal choices; `ygg.classification.boolean` as Yes/No), `range` (`ygg.value.number`) or `text` (any other type with a condition value). Types without one (shapes, masks) get no control.
  - `formPredicates(controls, types, url, texts)` turns them into the index's `FormFilter` predicates; an unanswered field matches no filter, a filter of a field the manifest no longer has is ignored.
  - The worklist shows "Filters (n)" (`worklist-filters-toggle`, open when some are set) above the count, a control per field (`worklist-filter-<field id>`) and "Clear filters" (`worklist-filters-clear`).
  - **URL:** choices and ranges are the workspace route's `form` search parameter (`parseUrlFormFilters` validates it; TanStack's JSON search encoding). `pages/Workspace.tsx` wraps `navigate` so every move inside the workspace keeps it. "Contains" text stays in `WorklistView.formText` (page state, never the URL).
- **Wizard workspace preview** (`apps/web/src/wizard/preview/`):
  - `WorkspacePreview.tsx`: a "Workspace preview" section (`workspace-preview`) under the modalities, structure and tasks steps, outside `ReadOnly`, opened with `workspace-preview-toggle` (closed by default; `localStorage` `ygg-wizard-preview` remembers it per device). It renders the embedded `WorkspaceShell` (`workspace-preview-shell`, 36 rem high): the worklist zone picks the modality entry (`preview-entries`), the viewer area shows the entry's `HangingView` (the entry's protocol, else the plugin's first) or `ViewerSlot` on sample series, the task panel is `TaskPanelPreview` for that entry (`preview-tasks`, `preview-task-<id>`).
  - `sample.ts`: synthetic data made in the page: `sampleVolume(contrast)` (NIfTI-1 int16, 48 × 48 × 32 at 4 mm, a head with scalp, skull, brain, ventricles and an enhancing lesion; contrasts t1, t1c, t2, flair), `samplePhoto()` (192 × 144 RGB PNG with stored deflate blocks, no compressor), `sampleSeries(plugin, sequences)` (one series per sequence for `ygg.volume@1`, a photo for `ygg.image2d@1`, none otherwise) and `contrastOf`.
  - `TaskPanelPreview.tsx`: the task panel preview moved out of `GuidesStep.tsx` (same message IDs), with an optional `entry` filter and `guide` anchor.
- **`@yggdrasil/viewer-shell`:** `WorkspaceShell` `embedded` (fills its container, keys only while the focus is inside, `section`s instead of the `main`/`aside` landmarks, no Guide button).
- **Seed:** `scripts/seed/manifest.json` gains the `brain` entry (Brain MRI, sequences T1/T1c/T2/FLAIR, DICOM, `hangingProtocol: "t1-t1c-t2-flair"`); `scripts/seed.ts` `seedBrain` adds patient SEED-003 (Modena, male, 47) with a "brain MRI" study of four DICOM MR series (`brainSeries` in `scripts/seed/synthetic.ts`: 32 × 32 × 12, contrasts per sequence), once: it checks for a series of the `brain` entry, so existing databases get it on the next `make seed` (a new manifest version is published first).
- **Guides:** the setup tours of the modalities, structure and tasks steps end on the preview (`guide.setup.preview`).
- **Docs:** `docs/architecture.md` §10 (the preview) and §11 (filters, embedded shell).

**Verification**

- `make check`: green (pytest 1305 passed, 7 skipped; Vitest web 446, viewer-shell 39, scripts 12, …).
- New unit tests: `Worklist.test.tsx` (controls per type, predicates, URL validation, the worklist filtering by a choice, a range and text, axe), `wizard/preview/sample.test.ts` (the NIfTI reads with `readVolumeFile`, contrasts differ, the PNG inflates), `scripts/seed/synthetic.test.ts` (`brainSeries`), `viewer-shell/tests/shell.test.tsx` (embedded: no landmarks or Guide button, keys only inside, axe).
- E2E (new): `projects.spec.ts` "Ada filters the worklist by clinical form answers; a reload keeps the filters" (Sex = Male, Age 40–50 → SEED-003; reload and opening an item keep `?form=`; clear) and "the seeded brain MR study opens in the four-sequence hanging protocol" (labels T1, T1c, T2, FLAIR, every cell loaded, the ventricles brighter on T2 than on T1 and FLAIR, axe); `wizard-structure.spec.ts` "the workspace preview follows the draft, on sample images only" (the entry's `t1-t1c-t2-flair` protocol on four loaded sample volumes; renaming a task, adding an option and adding a labelmap task update the panel; no request to the project's patients, studies, series, assets or annotations, nor to the storage host; axe); `a11y-routes.spec.ts` opens the preview on the tasks step and runs axe. Seeded counts in `projects.spec.ts` updated (3 patients, 3 studies, 7 series, 66 assets).
- `make seed` twice on the development database: the first run published manifest version 6 and added SEED-003; the second changed nothing.
- `CI=1 make e2e`: 145 passed, 3 skipped (opt-in specs), no retries needed, 8.0 min.

**Decisions and deviations**

- **"Contains" text is not kept in the URL** (the WP said filters are kept in the URL): typed free text may be patient data, and URLs reach server access logs and browser history. Choices and number ranges (manifest option IDs and bounds) are.
- **The preview opens on request**, and also sits under the modalities step (the WP named structure and tasks): it loads Cornerstone, and layout and hanging protocol are chosen there.
- **Sample data is made in the page**, not taken from the seed: the preview then reads no project data at all, and works in a new project with no data.
- **A third seed patient** (SEED-003) carries the brain study, rather than a second study of SEED-001, so the queue and the CT tests are unchanged.

**Follow-ups**

- The preview's viewers show sample images only for `ygg.volume@1` and `ygg.image2d@1`; other modality plugins say there is no sample. Plugins could declare their own samples.
- Cornerstone logs "No imageId found within the specified criteria" while a NIfTI (local) volume is in MPR; harmless, also in the workspace.

**Gotchas**

- In `projects.spec.ts` a reload locks the keys (the seeded sign-in does not trust the device): call `unlockAgain` after `page.reload()`.
- `getByRole("option", { name: "Male" })` also matches "Female": pass `exact: true`.
