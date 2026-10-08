# WP-67 · Multi-volume series and 4D NIfTI

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: viewer and formats)
- **Depends on:** WP-66
- **Spec:** §5, §12 (hanging protocols); `specs/geometry/volume-v1.md`; `docs/architecture.md` §11

## Goal

Series that hold several volumes (MR echoes, cardiac or perfusion phases, diffusion directions) and 4D NIfTI files are viewed one volume at a time with a selector, instead of as a flat stack or only their first volume.

## Inputs from earlier WPs

- WP-24: multi-volume series (echoes, phases) show as stacks; 4D NIfTI shows only its first volume.
- WP-66: multi-frame DICOM volumes with per-frame geometry.
- Labelmaps and processors address one volume through the series' canonical geometry (`volume-v1.md`).

## Scope

- Split a series into volumes by the attributes that distinguish them (Echo Number, Temporal Position, Diffusion b-value and direction, or the 4th NIfTI dimension), recorded in the series metadata (additive).
- A volume selector in the viewer (keyboard accessible), kept in the URL; hanging protocols can name a volume.
- Decide and record how a labelmap or processor job on such a series names its volume (a selector field or the first volume only), with the contract change if any.

## Out of scope

Time-series analysis tools.

## Acceptance

- Vitest: splitting a synthetic dual-echo MR series and a 4D NIfTI gives the expected volumes.
- E2E: open each volume of a dual-echo series and of a 4D NIfTI; the selector is reachable by keyboard; reload keeps the selected volume.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **Contract** (`specs/data/entity-meta-v1.schema.json`, additive; `specs/README.md` Unreleased): the DICOM asset structure records `echoNumber` (Echo Numbers, first value), `temporalPosition` (Temporal Position Identifier), `diffusionBValue` and `diffusionDirection`; the series variant gains `volumes` (2–4096 `VolumeKey`s: those fields, or a 4D NIfTI file's `index`), its `geometry` being volume 0's. Fixtures: four valid, four invalid. **`specs/geometry/volume-v1.md` §7** (new, informative-normative like the rest): the splitting rule, the metadata, and that annotations name no volume (§3.3 and §4.3 point to it).
- **Ingest** (`packages/ingest/src/dicom.ts`, `volumeKeyOf`): reads the four attributes from each de-identified instance's top-level data set (all are unlisted IS/FD attributes the de-identification keeps).
- **Split** (`packages/cornerstone/src/geometry.ts`): `splitVolumes(assets)` → `SeriesVolume[]` (`{ key, assets }`, in key order) or null. Only a series `dicomVolume` refuses as `several-volumes` is split; attributes are added in order (echo, temporal position, b-value + orientation) while their values differ, until no group shares a position; no split when a group has none of the kept attributes. `compareKeys` orders keys. Each volume's geometry is `dicomVolume(volume.assets)`.
- **4D NIfTI** (`volumeFile.ts`): `readVolumeFile(file, "nifti", { volume })` reads volume t (`VolumeData.volumes` gives the count; gzip inflation stops after volume t, `gunzip`'s new `stop`); `readVolumeLayout(file, format)` gives the header's geometry and volume count; `readVolumeGeometry` still refuses 4D files. The worker and `loadVolume(assets, read, volume)` pass the index; `Volume.volumes` is the count.
- **Upload** (`apps/web/src/upload/run.ts`, `seriesLayout`, exported with `SealedMeta`): writes `geometry` (volume 0's) and `volumes` for split DICOM series and 4D NIfTI files.
- **Viewer** (`VolumeViewer.tsx`): `VolumeSelector` (toolbar group `volume-volumes`: previous/next buttons `volume-previous-volume`/`volume-next-volume`, a React Aria select `volume-volume` with `data-volume`, options `volume-option`; shortcuts `volume.previous-volume` Page Up and `volume.next-volume` Page Down, active cell only); labels `Echo n`, `Phase n`, `b B` / `b B (x, y, z)`, `Volume n` (`volumeLabel`). `volume-viewer` has `data-volume`. Switching volumes reloads the viewports in place and keeps their cameras when the geometries agree (`Carried`). A volume that is not regular shows as a stack of its instances with the selector. Labelmaps and shapes get volume 0's geometry (`canonical`) whichever volume is shown.
- **Seams:** `ViewerProps.volume` / `onVolume` (plugin-api; the viewer keeps its own choice without `onVolume`), `ViewerSlotProps.volume` / `onVolume`, `HangingCell.volume`, `HangingViewProps.renderSeries(series, layout, volume)`. The workspace route has `?volume=` (positive integers; 0 is the default and omitted), kept across `?asset=` changes and dropped when another item opens.
- **SDK** (`yggdrasil_processor.volumes`): `load_series(series, job=None, volume=0)` and `series_volumes(series)`; DICOM volumes are chosen by their instances' metadata keys (volume 0 on the series' geometry, others on what their instances make), 4D NIfTI by `dataobj[..., t]` after checking the header; a 4D file without metadata keys reads its first volume. README and the docs site's `processor-sdk.mdx` say so.
- **Synthetic data** (`scripts/seed/synthetic.ts`): `ctSeries(…, { echoes })` (Echo Numbers and Echo Time per echo; `CtValue` takes the echo), `orientationPhantom(storage, volumes)` (4D; volume t is the phantom times t + 1).

**Decision (scope item 3): annotations and jobs name no volume.** Voxel and patient selectors and labelmaps on a multi-volume series lie on its `geometry`, volume 0's; they show and are painted on every volume through LPS positions (the threshold brush samples the volume on screen). Processor jobs keep targeting the series; a processor reads the volume it needs (`volume=n`) and writes on the series' geometry. No selector or job contract changed. Recorded in `volume-v1.md` §7 and `docs/architecture.md` §11.

**Verification** (this session)

- Vitest: `packages/cornerstone/tests/multivolume.test.ts` (10: echoes, temporal positions, echoes × phases, diffusion with b0 first, no split for one volume / nothing to tell apart / an attribute leaving shared positions / instances lacking it, an irregular volume; 4D NIfTI volumes plain and gzipped on one geometry, `readVolumeLayout`, refusals, inflation stopping before later volumes); `packages/ingest/tests/pipeline.test.ts` "splits a dual-echo MR series into its echoes" (real files through scan, de-identification and prepare: each echo has the single-echo series' geometry); `apps/web/src/upload/run.test.ts` (+2, `seriesLayout`); `packages/viewer-shell/tests/hanging.test.tsx` (+1, a cell's volume reaches the viewer).
- SDK: `sdk/python-processor/tests/test_multivolume.py` (dual-echo DICOM, 4D NIfTI); full SDK suite 486 passed.
- E2E `e2e/multivolume.spec.ts` (real upload and ingest, strict CSP): a dual-echo MR series' metadata lists both echoes with echo 1's geometry; it opens in MPR (not a stack) on Echo 1 with the expected marker greys; Tab reaches the selector, Enter / arrows / Enter pick Echo 2 (URL `volume=1`, echo 2's greys); a reload keeps Echo 2; Page Up returns to Echo 1. A 4D NIfTI's metadata lists three volumes by index; each volume's window starts on its own range (the superior marker × (t + 1)); the keyboard picks Volume 3, a reload keeps it, Page Up gives Volume 2. axe passes; no plaintext leaks, no console errors. `CI=1 … playwright test e2e/multivolume.spec.ts --retries 0`: passed.
- `make check`: green (pytest 1302 passed, 7 skipped; Vitest cornerstone 117, web 421, viewer-shell 38, ingest 25, specs 392). `make gen`: no drift.
- Full `CI=1 make e2e`: 134 passed, 3 skipped (opt-in), 1 flaky (`projects.spec.ts` guides test, passed on retry; the known flake WP-63 also saw, unrelated).

**Follow-ups**

- Cardiac cine series without Temporal Position Identifier (phases told apart only by Trigger Time, which varies per slice) and diffusion series whose b-values are only in private tags stay stacks.
- Enhanced multi-frame instances that hold several volumes (per-frame echo or diffusion values in the functional groups, or one volume per instance without top-level keys) are not split.
- 4D NRRD files are refused as before; a 4D NIfTI larger than 2 GiB can show only the volumes whose end lies within 2 GiB of inflated data.
- Series uploaded before this WP have no `volumes` and their instances no keys: they stay stacks until re-uploaded (dev data; the play instance was not touched).
- A switch to a volume re-reads a NIfTI file (decrypt and inflate up to that volume); a cache of the decrypted file would make switching instant.

**Gotchas**

- Volume switches reuse the viewport elements: Cornerstone's `CrosshairsTool` listens on them (`VOLUME_VIEWPORT_NEW_VOLUME`), so the cleanup disables it before destroying its tool group, or the destroyed tool throws `viewportsInfo` errors when the next volume is set.
- React Aria's `Select` renders a hidden native `<select>` with every option's text: read the trigger button's text (`getByRole("button")`), not the select's.
- After a reload the worklist is collapsed again: expand it before clicking another series.
