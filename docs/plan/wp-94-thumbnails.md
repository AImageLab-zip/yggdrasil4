# WP-94 · Thumbnails and label example images

- **Status:** done-with-followups
- **Phase:** 2 (item 18, [later-phases.md](later-phases.md))
- **Depends on:** WP-79
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 18 and the owner's decisions there first)

## Goal

Worklists show thumbnails, and label guideline cards show example images.

## Scope

- Thumbnails generated in the browser at ingest as an encrypted asset role; shown in the worklist.
- Example images for label guidelines, stored encrypted per project (resolve architecture §15 deviation 8 and record the decision).

## Acceptance

- E2E: thumbnails appear after upload; a guideline card shows its example.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**Status: done-with-followups** (13 October 2026, one session). Uploads make a thumbnail per series, which the worklist draws; admins add example images to guidelines in the wizard, which the task panel's guideline cards show. Resolves architecture §15 deviation 8; `docs/architecture.md` §31 is the design record; contracts **1.20.0**.

### What exists now

- **API** (migration `0034`): `AssetRole` gains `thumbnail` (written with `data.upload`, filed under a series, not counted in it) and `example` (written with `manifest.edit`; no series, study, patient or **site**: `assets.site_id` is nullable for it alone; check constraints `one_parent`, `source_in_series`, `example_no_site`). `GET …/assets?role=source|thumbnail|example` (default `source`; `derived` stays unlisted). `data.assets.readable(access)` lets every member read example images whatever their site scope (list, get, downloads); `AssetOut.siteId` is nullable. `Asset.parent_id` is the project's ID for an example. Audit actions `example.upload` and `example.delete` (project-wide, no site); the purge's abandoned-upload sweep uses `example.delete` for them. No new operations, so no new authz sweep gates. Tests: `apps/api/tests/test_thumbnails.py`.
- **Contracts 1.20.0** (additive): `common` `exampleImages`/`exampleImage` (`{asset}`, 1–4) on `option`, `label`, and the items of `ygg.ontology.term` and `ygg.relation.link` configs; `entity-meta` asset `format` `thumbnail` and `example` (description only); YGG1 §4.1: an example's `entity-meta` context names the project's ID as parent. Fixtures under `specs/fixtures/types/ygg.classification.single/config-v1` and `ygg.segmentation.labelmap/config-v1`.
- **`@yggdrasil/ingest/thumbnail`**: `thumbnailOf(preview, masks, size = 128)` (masks blacked out, area-averaged downscale, never up) and `encodePng` (8-bit RGBA PNG, `CompressionStream("deflate")`). Tests `packages/ingest/tests/thumbnail.test.ts`.
- **`@yggdrasil/plugin-api`**: `GuidelineItem.examples`, `GuidelineExample`, `Guidelines.withExamples` (in `itemGuidelines`).
- **Web:** `upload/run.ts` `uploadThumbnail` (after a series' assets and geometry, once per series via `thumbnail:<key>` in the kept run state; only series the scan marks `pixels`; failures are logged and skipped); `upload/sealing.ts` `AssetParent` `{ example: true }`; `data/pictures.ts` (`seriesThumbnailQuery`, `exampleImageQuery`, `drawPicture` with EXIF orientation, via `ImageDecoder`), `data/PictureCanvas.tsx` (`data-state` drawing/drawn/failed); `workspace/SeriesThumbnail.tsx` and the `Worklist` `thumbnail` prop (`data-guide="worklist-thumbnail"`); `guides/examples.ts` (`prepareExample`: PNG/JPEG ≤ 10 MiB de-identified by `@yggdrasil/deid`, loaded on demand; `storeExample` with a stale-epoch retry), `guides/ExampleImage.tsx`, `GuidelineCards` `projectId` (cards for items with a guideline or examples; `guideline-examples`, `guideline-example`); the wizard's Guides step `ItemExamples` (`guides-item`, `guides-example-add`, `guides-example-remove`), autosaved with the draft; `TaskPanelPreview` `projectId`; the console's storage table names the new roles.
- **Guides and texts:** `setup.guides` gained the `guides-example-add` step; the workspace tour's worklist text mentions thumbnails (snapshots updated); en catalog regenerated.
- **E2E** `apps/web/e2e/thumbnails.spec.ts`; `fresh.ts` `assetsOf(series, role)`; `resume.spec.ts` counts thumbnail PUTs.
- **Docs:** spec §4 (asset row), §5 (ingest), §12 (guideline cards); architecture deviation 8, §14, §31; specs README 1.20.0; YGG1 README §4.1; later-phases item 18; landing `annotate.md`.

### Verification

- `make check`: green (pytest 1814 passed, 8 skipped; web Vitest 588 passed, 1 skipped; every package's tests, lint, typecheck). `make gen` regenerated validators, types, `openapi.json`, `schema.d.ts` and the en catalog.
- `apps/api/tests/test_thumbnails.py` (2 tests): thumbnails uncounted, listed only with `role=thumbnail`, hidden from another site, `data.upload` required and a series required, `role=derived` refused; example images with no parent or site, read, listed and downloaded by a member of another site, refused to annotators (403) and with a parent (422), audited `example.upload`/`example.delete`, deletable by admins only, swept when abandoned. `test_migrations.py`, `test_asset_authz.py`, `test_attachments.py`, `test_purge.py`: passed.
- E2E `thumbnails.spec.ts` (`CI=1 playwright test --retries 0`): passed. A PNG photo uploaded through the upload page gets one thumbnail asset (`{format: thumbnail, mediaType: image/png, image: 128 × 96}`, the lesion's colour in the middle, the skin at the corner), the worklist draws it (axe clean); in the wizard the admin adds a PNG example to "Benign" (drawn, "Example 1 of Benign", axe clean), publishes version 2, which names the asset; the task panel's guideline card draws it at its own size (axe clean), with no Blob/URL leaks, no CSP violation, no page error. Screenshots of the worklist, the wizard step and the card were checked.
- Full `CI=1 make e2e` on a fresh `ygg_e2e`: 181 passed, 3 skipped (opt-in), 2 failed: both cases of `resume.spec.ts`, which counted storage PUTs after resuming and now also saw the series' thumbnails. The test now counts the thumbnails completed after the resume too (and checks each of the 3 series has one); `resume.spec.ts` then passed (2 tests, `--workers 1`).

### Decisions (taken without the owner)

- **Example images belong to the project**, not to a patient's series: no parent row and no site (the only nullable `site_id`), readable by every member; their metadata is bound to the project's ID (no new YGG1 encoding).
- **Thumbnails only where the review's preview already decodes the pixels** (pictures, HEIC, image DICOM native or JPEG Baseline), of the middle image, 128 pixels, masks applied, uploaded after the series; not part of `prepare`, so `prepare` stays deterministic and no file is converted.
- **No captions** on examples (the manifest's text encryption would not cover them); the alternative text is "Example N of <item>".
- **Removing an example** from a draft leaves its asset (earlier versions may name it).

### Follow-ups

- Thumbnails of volume files (a middle slice of NIfTI/NRRD), videos (a frame), slides (the coarsest level), meshes and signals; a backfill for series uploaded before WP-94.
- A sweep of example assets no manifest version names; the server could also check at publish that named examples exist.
- Example images in exports (the dataset card lists guidelines only) and an enlarged view of an example.
- Italian texts of the new messages (WP-80).

### Gotchas

- A test that counts an upload's storage PUTs or listed assets now sees one more small asset per previewable series (role `thumbnail`, not in the default listing but a PUT of its own).
- `ImageDecoder` draws thumbnails and examples (Chromium, Firefox 133+); a browser without it shows nothing (`data-state="failed"`), never a Blob URL.
- Example uploads take the project's keys: in a `shell` project (no epoch yet) the slot is refused; the wizard says so in the item's alert.
