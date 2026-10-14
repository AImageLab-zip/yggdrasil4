# WP-106 · Follow-ups: annotation, viewer and ingest

- **Status:** partial
- **Phase:** 2, unified (after-G2 list (later-phases.md): Annotation; Viewer, formats and ingest, [later-phases.md](later-phases.md))
- **Depends on:** WP-103
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md), after-G2 list (later-phases.md): Annotation; Viewer, formats and ingest, first)

## Goal

Close the feature gaps Phase 1b left in annotation, the viewer and ingest.

## Scope

- Every item of the "Annotation" and "Viewer, formats and ingest" lists of "After G2" in later-phases.md that is a feature or a bug (not a test-environment note): offline answering of unopened items, region-task gaps, per-frame masks on multi-frame images, shape editing gaps, proposals navigation, merging series across studies, NIfTI/NRRD header review, de-identification edge cases, plugin-declared wizard previews, and the rest.
- Mark each item done or dropped (with the reason) in later-phases.md.

## Out of scope

Safari and physical-tablet testing (owner's devices).

## Acceptance

- Each fixed item has a test; the list in later-phases.md is updated.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**Status: partial** (14 October 2026, one session). Of the "Annotation" and "Viewer, formats and ingest" lists of `later-phases.md` (After G2), every item is now marked there: done (with its WP), dropped (with the reason), or still open. **What remains** (the next session continues here):

1. **Volumes (WP-67):** cardiac cine series without Temporal Position Identifier, diffusion series whose b-values are only in private tags, and enhanced multi-frame instances holding several volumes still stay stacks; **4D NRRD** is still refused (contract wording of `VolumeKey.index`, the viewer's `readVolumeFile`, `seriesLayout`, the SDK's `load_series`).
2. **Decode fixtures (WP-69):** 12-bit JPEG Extended and JPEG XL instances for the decode matrix; this host has no encoder for them (no dcmtk, gdcm, cjxl or pylibjpeg).
3. **Ingest (WP-71):** a header-only review of NIfTI and NRRD (inflate the header only); matching re-uploads from another device by the server's decrypted asset metadata.

**What exists now** (architecture §11, "Follow-ups of WP-106")

- **Shapes** (`packages/cornerstone/src/shapes.ts`, `ShapeOverlay.tsx`; `packages/viewer-shell/src/{undo.ts,shapes.ts}`; `apps/web/src/annotate/shapes.ts`): `ringsCross`, `ViewShape.moveHandle` → `Selector | undefined` (a move making a simple polygon cross itself is refused; `moveTo`/`nudge` follow); `UndoCommand.merge` + `MERGE_MS` (runs of nudges of one shape are one entry; `ShapeLayer.change(…, how: "nudge")`); `ShapeRevealers` (`ShapeLayer.revealers`), `ShapeView.goTo` (stack: nearest image of a placed series; volume: `sliceThrough`), `selectorCentre`; `WorkspaceShapes.reveal(annotation)` and `resolve(key, choice)` (taking the saved polygon drops its hole in progress); `Proposals` `onShow` → "Show in the view" (`proposal-show`).
- **Session** (`annotate/session.ts`): `resolve(…, "mine")` after a deletion elsewhere moves the region answers to the new annotation ID (`adopt`).
- **Regions** (`annotate/regions.ts`): `RegionParent.targetKind`; `regionContext(context, parent)` and `regionFields(…, parent, …)` put a shape's own image in the show-if path. `pages/Workspace.tsx`: a queue item naming a region task selects the first pending shape on its target.
- **Offline** (`annotate/TaskPanel.tsx`): `unreachable` (no list yet, and the query paused or failing transiently) loads the session from device drafts; notice `tasks-offline`; device drafts query `networkMode: "always"`. `LabelmapStore` re-reads masks whose download failed `offline` (`readAgain`, `retryNow`, back-off 5 s → 60 s), message `labelmap.unreadableOffline`; uploads reuse the draft's NIfTI (`Working.draftFile`).
- **Hidden drafts** (`AnnotateSection.tsx`): Submit stays enabled while hidden tasks' drafts remain (`toWithdraw`), and deletes them.
- **Viewer** (`packages/cornerstone`): `FrameLoadError` and `quietFrameLoadErrors` (`loader.ts`), unwrapped in `StackViewer`; `stackImages` sorts an enhanced instance's frames by `framePositions`; `volumes.ts` keeps the latest file of several volumes (`KEPT_FILE_BYTES` 512 MiB, `forgetVolumeFiles` from `purge()`).
- **Plugin API 1.1.0** (`packages/plugin-api`, CHANGELOG): `ModalityPlugin.previewSamples` (`PreviewSequence`, `PreviewSeries`, `PreviewAsset`); samples moved into `plugins/modality-volume/src/sample.ts` and `plugins/modality-image2d/src/sample.ts`, new ones in `plugins/modality-mesh/src/sample.ts` (an ellipsoid STL) and `plugins/modality-signal/src/sample.ts` (a three-channel EDF); `wizard/preview/sample.ts` turns them into viewer data. Landing `modality-plugin.mdx` documents it.
- **Design tokens** (`packages/ui/src/tokens.css`): `@media (pointer: coarse)` gives `:root` and compact subtrees the comfortable density.
- **Ingest:** `apps/web/src/upload/ingest.ts` routes files no plugin takes to the plugin of an NRRD header in their folder; `packages/ingest/src/pipeline.ts` pairs a header's data files by name from those (`unmatched`) and drops their `format` rejection. `upload/grouping.ts`: `canMerge` across a patient's studies, `mergeInPatient` (replaces `mergeInStudy`); `StudyAssignment` lists other studies' series as "Study n · …" (`patient`, `onPatientChange` props).
- **De-identification** (`packages/deid/src/private.ts`): DS/IS read as UN kept as their text; AT read as UN kept as tags; `PROFILE_VERSION` 8.
- **Docs:** architecture §10 (preview samples) and §11; later-phases (each item marked); landing `modality-plugin.mdx`; SDK README (bounds of the SDK's own reads).

**Decisions** (no questions asked; the recommended option each time)

- Dropped with reasons (later-phases): a processor's region answer on a draft box in review; a per-frame model for radiograph entries (media-time entries have one since WP-87/89); voxel shapes without a canonical geometry; patient-LPS as the drawing space; one-finger pan under a shape in progress; site-scoped admins' form counts (admins are never site-scoped); compressed frames larger than their header (codecs bound them; the side is checked); back-fill of pre-WP-63/66/67 series (no released data); a volume cell following a geometry-less stack; 4D NIfTI over 2 GiB (the inflation bound); Analyze 7.5 (not a spec format, no orientation); merging across patients; codes in walked sequences and implicit VR private sequences (removal is the safe side).
- **Vertex moves that cross** are refused rather than repaired; a polygon that already crosses itself (drawn elsewhere, or a processor's) stays editable.
- **Nudge runs** merge for one second between key presses, per shape, and stop at an undo or redo.
- **"Show in the view"** for proposals only (selecting one's own shape does not move the views, so existing gestures keep their place).
- **Offline answering** treats the empty list as "unknown": a reading saved elsewhere meanwhile becomes a conflict at the first save, which the reader settles.
- **The kept 4D file** is one file up to 512 MiB, plaintext in memory only, dropped when the keys lock.
- **Touch density** follows `(pointer: coarse)` in CSS rather than a script, so it applies before the app renders.
- **Cross-study merges** go into the study of the series the uploader merges into; a study left empty goes.
- **`PROFILE_VERSION` 8**: kept private DS/IS text and AT values change the output for the same input.

**Verification** (this session; see the PR for the final runs)

- Unit: `ShapeTaskField.test.tsx` (combo box over eight labels; hole dropped with the saved polygon), `cornerstone/tests/shapes.test.ts` (crossing moves refused; `selectorCentre`), `viewer-shell/tests/shortcuts.test.ts` (undo merge), `session.test.ts` (Keep mine moves region answers), `regions.test.ts` (new: show-if on the shape's image), `labelmaps.test.ts` (offline re-read; upload reuses the draft's file), `AnnotateSection.test.tsx` (hidden draft deleted), `release.test.ts` (`FrameLoadError`), `stack.test.ts` (enhanced frames by position), plugin `sample.test.ts` ×4, `ui/tests/tokens.test.ts`, `ingest/tests/pipeline.test.ts` (LIST of `.dat`/`.bin`, a stray file refused), `grouping.test.ts` and `StudyAssignment.test.tsx` (new: cross-study merge), `deid/tests/options.test.ts` (DS text, AT).
- `make check` green; `CI=1 make e2e`: 190 passed, 3 skipped, 1 flaky (the new region-tasks selection, which raced the annotation list: fixed, then `region-tasks.spec.ts --repeat-each 2` passed).
- E2E run alone: `autosave-sync.spec.ts` (+ offline answering), `region-tasks.spec.ts` (queued item selects a pending box), `proposals-3d.spec.ts` (Show in the view), `wizard-structure.spec.ts` (mesh and signal samples), `touch.spec.ts` (comfortable density), `formats.spec.ts` (NRRD LIST of `.dat` files), `multivolume.spec.ts` (no storage request on a volume switch).

**Gotchas**

- `ShapeLayer.change` has a fourth argument (`how`); test fakes of `WorkspaceShapes` need `resolve` and `reveal`.
- A `vi.mock` of `@yggdrasil/cornerstone/labelmap` in `labelmaps.test.ts` wraps `writeLabelmap` to count calls; it still writes real files.
