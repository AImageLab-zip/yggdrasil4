# WP-66 · Multi-frame DICOM volumes

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: viewer and formats)
- **Depends on:** WP-63
- **Spec:** §5 (volume modality), §12; `specs/data/entity-meta-v1`; `specs/geometry/volume-v1.md`; `docs/architecture.md` §11

## Goal

Enhanced and other multi-frame DICOM (CT, MR, PT) open as volumes with MPR, like single-frame series.

## Inputs from earlier WPs

- WP-24: enhanced or multi-frame DICOM is not shown as a volume because `AssetMeta` lacks per-frame positions; such series show as stacks.
- WP-63: the SDK and the series geometry handle multi-frame DICOM (Per-frame Functional Groups).
- WP-23: decoding paths for multi-frame DICOM were never tested (covered for decoding by WP-69).

## Scope

- Record per-frame position and orientation (from the Per-frame and Shared Functional Groups) in the asset's metadata (`entity-meta-v1` asset variant: an additive field; changelog), computed at ingest.
- The volume loader builds the volume from the frames of one or more multi-frame instances; hanging protocols treat it like any other volume.
- Labelmaps and shapes on such volumes use the same geometry (`volume-v1.md`).

## Out of scope

Multiple volumes in one series (echoes, phases) and 4D NIfTI (WP-67).

## Acceptance

- Vitest: per-frame geometry from an Enhanced CT fixture (synthetic, generated) matches the single-frame equivalent.
- E2E: upload an Enhanced CT, open it in MPR with crosshairs, paint a labelmap on it, reload.
- Contracts tests in both languages pass if the schema changed; `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **Contract** (`specs/data/entity-meta-v1.schema.json`, DICOM asset structure; additive, `specs/README.md` Unreleased): `framePositions` (each frame's Image Position (Patient), frame 1 first, at most 4096) and `sliceThickness`. `framePositions` is present only when there is one per frame and the frames share their orientation and pixel spacing, which `imageOrientationPatient`, `pixelSpacing` and `sliceThickness` then hold. Fixtures `valid/asset-dicom-enhanced.json`, `invalid/asset-frame-position-short.json`, `invalid/asset-slice-thickness-zero.json` (checked by the TS and Python contract tests).
- **Ingest** (`packages/ingest/src/dicom.ts`, `structureOf` → `framePlacement`): reads each frame's placement from its Per-frame Functional Groups item, then the Shared Functional Groups, then the top-level data set (the SDK's order: Plane Position, Plane Orientation, Pixel Measures). De-identification keeps these sequences (unlisted, walked; their DS values stay), so the de-identified data set is what is read. Frames that differ in orientation (beyond `ε_dir`) or pixel spacing, a per-frame sequence of another length than Number of Frames, or more than 4096 frames: no `framePositions` (the series stays a stack, reason `multi-frame`). Every DICOM asset now also records `sliceThickness`.
- **Geometry** (`packages/cornerstone/src/geometry.ts`): `dicomVolume` places each frame of an asset with `framePositions` as a slice, mixed with single-frame instances and frames of other instances; it returns `slices` (`{ assetId, frame? }` in k order) beside `order` (each slice's asset, repeated for a multi-frame instance). A one-slice volume's spacing is its `sliceThickness` (§3.4) when the metadata has it, else 1 as before. The upload (`apps/web/src/upload/run.ts`, unchanged) therefore writes multi-frame series' `geometry`, and the SDK reads them on it without its fallback warning.
- **Viewer** (`volumes.ts`, `loader.ts`): the streaming volume is built over `slices.map(imageIdOf)` (`ygg:<asset>?frame=<n>`); the loader answers a frame's image plane from `framePositions` until its instance is naturalized; Cornerstone's naturalized metadata (`combineFrameInstance`) then reads the functional groups itself, rescale and VOI included. Release drops every frame image ID. Hanging protocols, MPR, crosshairs, shapes and labelmaps need no change: they work on the volume's geometry.
- **Synthetic data** (`scripts/seed/synthetic.ts`): `enhancedCt(pseudonym, options)` writes the `ctSeries` phantom as Enhanced CT Image Storage instances (no top-level placement; Shared FG: Pixel Measures, Plane Orientation, Pixel Value Transformation, Frame VOI LUT; Per-frame FG: Frame Content, Plane Position; `instances` picks which slices each instance holds, in any order; `frameOrientation` moves the orientation into each frame), and `orientationEnhancedCt` the orientation phantom.
- **E2E helpers:** `uploadPhantom(…, "enhanced")` uploads the orientation phantom as one Enhanced CT (frames odd slices first); `FreshProject.seriesMeta(seriesId)` opens a series' metadata.

**Verification** (this session)

- Vitest `packages/ingest/tests/pipeline.test.ts` (+5): an Enhanced CT (axial, coronal, sagittal; frames out of order, split over two instances) goes through scan, de-identification and prepare, its metadata validates, and `dicomVolume` gives the single-frame series' geometry with each slice the right frame; per-frame orientations that differ record no positions (`multi-frame`), ones that agree do. `packages/cornerstone/tests/volume.test.ts` (+3): frames of multi-frame instances lay out as the single-frame series, `sliceThickness` for one slice, mismatched frame counts refused.
- E2E `labelmap.spec.ts` "an Enhanced CT: MPR with crosshairs, a labelmap painted on it, after a reload": uploaded through the real ingest, the series' metadata has the single-frame phantom's geometry, it opens in `mpr` (not as a stack) with `W 400 L 40` from the shared Frame VOI LUT, a crosshair click moves the axial plane, the threshold brush at 350–450 HU (shared rescale) paints exactly the 16 marker voxels, saved and shown again after a reload; no plaintext leaks, no console errors. `CI=1 … playwright test e2e/labelmap.spec.ts --retries 0`: both tests passed.
- `make check`: green (pytest 1292 passed, 7 skipped; Vitest web 419, cornerstone 107, ingest 24; lint, typecheck). `make gen`: no drift. Full `CI=1 make e2e`: 134 passed, 3 skipped (opt-in), no flakes.

**Deviations and decisions**

- **Orientation is recorded once**, not per frame: a volume needs one orientation (§3.1), so frames that disagree record no positions and stay a stack. This keeps the metadata within the 256 KiB `enc_meta` limit (4096 positions of at most about 55 bytes).
- **`sliceThickness`** (WP-63's follow-up) is recorded for every DICOM asset and used for one-slice volumes. Assets uploaded before keep spacing 1, so their masks still match.
- Legacy multi-frame objects without functional groups (top-level position only, e.g. NM) are not volumes, as before.

**Follow-ups**

- Existing multi-frame series (dev data; the play instance, not touched) have no `framePositions` and no series geometry: they stay stacks until re-uploaded; processors read them through the SDK fallback.
- A stack of an enhanced multi-frame instance lists its frames in file order (`stackImages`), not by position.
- Echoes and phases in one series (WP-67).

**Gotchas**

- Cornerstone's `combineFrameInstance` only combines functional groups when **both** Per-frame and Shared sequences exist; the synthetic files have both.
- The slices' `order` repeats an asset for each of its frames: code mapping a slice to "the image" (the task panel's `?asset=`) gets the instance, which is right for asset-level tasks.
