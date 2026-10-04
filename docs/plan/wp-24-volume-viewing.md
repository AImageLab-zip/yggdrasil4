# WP-24 · Volume viewing: MPR, crosshairs, hanging protocols

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-23
- **Spec:** §5 (volumetric radiology, Viewer Shell hanging protocols), §12 (synchronized MPR with crosshairs, window/level presets); `specs/geometry/volume-v1.md`

## Goal

Three-plane viewing for CT and MRI, and multi-sequence layouts.

## Inputs from earlier WPs

- WP-12: DICOM volumes from shuffled instances and NIfTI (sform and qform) rendered correctly in MPR; left-handed NIfTI frames pass through unchanged; `nifti-reader-js` prefers a qform whose code exceeds the sform's, which differs from `volume-v1.md` §4, so apply the spec's precedence yourself.
- WP-19: asset metadata carries the DICOM sort fields, so a volume can be laid out before every instance is fetched.
- Descriptors list `layouts` and `hangingProtocols`; manifest entries name a default `layout` and `hangingProtocol` (WP-13, G1).
- WP-23: `packages/cornerstone` (engine, `ygg:` loader with `registerSource`/`releaseAsset`, `stackImages`, `edgeLabels`, presets, test hooks, `e2e/viewer.ts`); the volume plugin's `stack` viewer is the fallback for `mpr` until this WP. The spike's NIfTI worker and NIfTI/MPR test steps were deleted from the tree; take them from commit `c0ace70` (`apps/web/spike/`, `apps/web/e2e/cs3d-spike.spec.ts`).

## Scope

- **Volume loading:** DICOM series become a volume using the `specs` geometry; NIfTI and NRRD through the worker parser, per `volume-v1.md`.
- **MPR:** axial, sagittal and coronal views with synchronized crosshairs and window/level sync.
- **Hanging protocols:** an API in `packages/viewer-shell` for layout grids and series-assignment rules (by manifest sequence), and the volume plugin's protocols, for example a 2×2 grid of T1, T1c, T2 and FLAIR with linked navigation, chosen by the manifest entry.
- **Optional:** a 3D volume-rendering preset, if it is cheap with the installed Cornerstone version.

## Out of scope

Annotation tools (WP-27, WP-28).

## Acceptance

- Orientation phantom tests show correct L/R, A/P and S/I markers for both DICOM and NIfTI.
- E2E tests for crosshair sync and a hanging protocol.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **`packages/cornerstone`:**
  - `geometry.ts` (pure): vector helpers (`dot`, `cross`, `add`, `sub`, `scaled`, `norm`, `unit`), `EPS_DIR`, `epsMm`, `orthonormal`, `indexToWorld`, `worldToIndex`, and `dicomVolume(assets)`. That last one applies `volume-v1.md` §3 to the assets' `AssetMeta.dicom`. It returns `{ ok, geometry, order }` (asset IDs in slice order), or a `NotAVolume` reason: `missing`, `multi-frame`, `inconsistent`, `several-volumes` or `irregular`. `stack.ts` now takes its vectors from here.
  - `volumeFile.ts` (pure): `readVolumeFile(bytes, format)` for NIfTI-1/2 (`.nii`, `.nii.gz`, either byte order) and attached NRRD (raw, gzip and text encodings; RAS or LPS space), giving `{ geometry, scalars }`.
    - The affine follows §4: sform, then qform (quaternion as in nifti1_io, qfac from pixdim[0]), then pixdim. Metres and micrometres are scaled to mm.
    - Scaled data and types Cornerstone lacks become float32. Errors are `VolumeFileError` with code `format`, `unsupported` or `geometry` (sheared axes).
    - gzip goes through `DecompressionStream`, never a Blob.
  - `volume.worker.ts`: runs `readVolumeFile` off the main thread and returns the value range. Buffers are transferred both ways.
  - `volumes.ts`: `loadVolume(assets, read)` → `Volume { volumeId, modality?, range?, loaded, release() }`.
    - DICOM: a streaming volume over the `ygg:` images. Only the first, middle and last instances are fetched before it is created; the rest stream in. `loaded` settles when every slice is in.
    - NIfTI/NRRD: a local volume with ID `ygg-volume-<n>` (no colon).
    - Errors are `VolumeLoadError` with a `VolumeErrorCode`.
  - `loader.ts`:
    - `ImageSource.dicom`: until an instance is downloaded, the loader's metadata provider answers its `imagePlaneModule` from the asset metadata (`plannedPlane`).
    - `prefetchInstance` and `uncacheImage` are exported. `releaseAsset` now also drops images cached without a load object, which streaming volumes create.
  - `VolumeViewer.tsx` (lazy, exported as `VolumeViewer`), by `layout`:
    - `mpr`: axial (two rows) beside sagittal and coronal. `CrosshairsTool` is the primary tool, with each plane's reference line in its colour; a click jumps the other planes through the point. Window/level is synchronized across the three (`createVOISynchronizer`).
    - `mpr-3d`: the three planes plus a `VOLUME_3D` rendering, using preset `CT-Bone` for CT and `MR-Default` otherwise. It has its own tool group: trackball rotate, pan, zoom.
    - `plane`: one view with an Axial/Sagittal/Coronal switch.
    - Common to all layouts:
      - Tools: window/level, pan, zoom; middle button pans, right button zooms, the wheel scrolls.
      - Window presets (CT only), and Reset, both on the undo stack.
      - Overlays per view: plane name, `Slice k of N`, `W … L …`, a scale bar and orientation letters (`edgeLabels`). Sampling switches to nearest-neighbour from `NEAREST_FROM`.
      - Notes: a streaming status while slices load, and a load-failure alert.
      - Linked navigation through `useViewerCell().link`.
    - A DICOM series that `dicomVolume` refuses, or that has one slice, renders `StackViewer` with the note `volume-as-stack`.
  - `testHooks.ts`: `exposeVolume(seriesId, viewports)` registers `{ planes, render, sampleWorld(plane, world), clientPoint(plane, world), focalPoint, viewPlaneNormal, voi }`. Plane keys are `axial`, `sagittal`, `coronal`, `plane` and `3d`.
  - `engine.ts` also registers `CrosshairsTool`, `TrackballRotateTool` and the `cornerstoneStreamingImageVolume` loader. `StackViewer` shows its toolbar and keys only when its cell is active.
- **`@yggdrasil/plugin-api`:** `HangingProtocol { rows, columns, cells: HangingCell[], linked? }`, `HangingCell { sequence?, layout? }`, and `ModalityPlugin.hangingProtocols`.
- **`@yggdrasil/viewer-shell`** (`hanging.tsx`):
  - `HangingView({ plugin, protocol, series, sequences, renderSeries, fallback })`: the grid, the protocol switch (`hanging-protocols`) when the plugin has more than one, and the active cell (pressed, or via its label button).
  - `assignSeries`, `hangingProtocols(plugin)`.
  - `NavigationLink` (`join(follow)` → `{ navigate, leave }`) and `useViewerCell()` → `{ active, shared, link }`.
  - `ViewerSlot` hides its layout switch inside a shared cell.
- **`ygg.volume@1`:**
  - Viewers `mpr`, `mpr-3d`, `plane` (`VolumeViewer`) and `stack`. The descriptor's `layouts` gained `plane`.
  - Protocols: `single` (1×1, the entry's layout) and `t1-t1c-t2-flair` (2×2 `plane` cells for sequences t1, t1c, t2, flair; linked).
- **`apps/web` `pages/Workspace.tsx`:**
  - Selecting a **study** shows `StudyViewer`: the hanging protocol of the study's first manifest entry with series, the protocol named by the entry's `hangingProtocol`. Selecting a series still shows that series alone.
  - The manifest's entries now come from `openedManifestQuery`, so sequence names are decrypted (`useEntries`).
- **Seed helpers** (`scripts/seed/synthetic.ts`):
  - `ctSeries` takes `plane` (`axial`, `coronal`, `sagittal`); the axial output is unchanged.
  - New: `ctPosition`, `orientationPhantomValue(lps)`, and `orientationCt(pseudonym, plane, options)`, the orientation phantom as a 64×64×32 DICOM series in HU.
- **Guide anchors:**
  - Volume viewer: `volume-viewer` (`data-layout`, `data-state`, `data-loaded`), `volume-tools`, `volume-tool-crosshairs|window-level|pan|zoom`, `volume-planes`, `volume-window`, `volume-reset`, `volume-axial|sagittal|coronal|plane|3d`, `volume-canvas`, `volume-plane`, `volume-position`, `volume-voi`, `volume-scale`, `volume-orientation-top|bottom|left|right`, `volume-streaming`, `volume-load-failed`, `volume-as-stack`.
  - Hanging view: `hanging-protocols`, `hanging-protocol` (`data-protocol`), `hanging-cell` (`data-active`, `data-series`), `hanging-cell-label`.
- **Shortcuts** (group "Volume viewer"): `volume.crosshairs` X (MPR), `volume.window-level` W, `volume.pan` H, `volume.zoom` Z, `volume.reset` R, `volume.previous` ↑, `volume.next` ↓ (scroll the last view pointed at), and in `plane` `volume.axial` A, `volume.sagittal` S, `volume.coronal` C.

**Verification**

- `make check` green. Vitest: cornerstone 27 (15 new), viewer-shell 27 (5 new), web 101, …; pytest 646. `make gen`: no drift.
- **Unit tests** (`packages/cornerstone/tests/volume.test.ts`):
  - The orientation phantom puts the right, anterior and superior markers, the body and the outside at their LPS positions. This holds for the sform (LAS, left-handed and kept) and qform (RPS, qfac −1) storages, gzipped, as NIfTI-2, and with a qform code higher than the sform's (the sform still wins).
  - Method 1, metres and micrometres, slope and intercept.
  - Refusals: sheared affines, unknown datatypes, truncated data.
  - NRRD in RAS and LPS, raw, gzip and text, big-endian. Other spaces and detached headers are refused.
  - `dicomVolume` on shuffled axial, coronal and sagittal series: voxel positions equal the files'. Inconsistent, duplicate, irregular, tilted, multi-frame and incomplete series are refused.
- **Component tests** (`packages/viewer-shell/tests/hanging.test.tsx`):
  - Assignment by ID or name, and the order fallback.
  - The link reaches every member except the one navigating.
  - The grid: labels in sequence order, one toolbar group, the same shortcut ID in every cell without a conflict, linked moves, activation from the label, the protocol switch, `single` keeping the layout switch. axe passes.
- **E2E** `e2e/volume.spec.ts` (real upload and ingest, strict CSP without `blob:` or `'unsafe-eval'`):
  - DICOM phantoms acquired axially and **sagittally**, and NIfTI phantoms (sform LAS `.nii`, qform RPS `.nii.gz`) in MPR: every plane shows each marker at its LPS position with the value its window predicts (±8). Each lies 35 mm from the centre on the correct side of the screen, and the letters are A/P/R/L, S/I/A/P and S/I/R/L.
  - Presets: Bone sets `W 1800 L 400` in all three views.
  - Crosshairs: a click in the axial view moves the sagittal plane to x = −35 (the right marker shows there) and the coronal plane to y = 40. A click in the coronal view moves the axial plane to z = 35 (the superior marker).
  - Window/level dragged in the sagittal view gives the same values in the other two.
  - `mpr-3d` renders the phantom.
  - The brain MRI study opens in `t1-t1c-t2-flair`: labels T1, T1c, T2, FLAIR. Wheel scrolling in T1 moves all four cells to the same z. T2 becomes active from its label (one toolbar), and ↓ there moves the others.
  - axe passes. No Blob, File or object URL, no CSP violation and no console error.
- `projects.spec.ts`: the seed CT now opens in MPR (three planes, `W 400 L 40`) before the existing stack checks switch the layout to `stack`. `viewer.spec.ts` sets its CT entry's layout to `stack`.
- `make e2e`: 37/37.

**Decisions and deviations**

- **Geometry is ours, not a library's:** `nifti-reader-js` stays out (its qform/sform precedence differs from §4); `readVolumeFile` implements §4 and §5 directly.
- **DICOM volumes are laid out before download** from `AssetMeta.dicom` through the loader's metadata provider, rather than decrypting every instance first as the spike did.
- **Maximum-intensity blend for planes** (architecture §11): with the default composite blend, CS3D 5.11's 0.05 mm slab rendered slices 8 % dimmer under SwiftShader (exactly 235/255) until the clipping planes moved; MIP over the same slab is exact.
- **Linked navigation is a shared LPS point in the shell**, not a Cornerstone camera synchronizer: it keeps `viewer-shell` free of rendering libraries and works across series without a common frame of reference.
- **Study view:** a study opens in its entry's hanging protocol, and a series opens alone. Cells left empty by the sequence rules take the remaining series in manifest order, so projects with other sequence names still fill the grid.
- **NIfTI and NRRD carry no modality:** Modality `OT`, initial window = value range, no CT presets.
- **3D (optional item) done:** `mpr-3d` uses Cornerstone's presets and is checked only for rendering something.

**Follow-ups**

- **WP-27/WP-28:**
  - Annotation tools join the `VolumeViewer` tool group. `selectTool` keeps crosshairs drawn (enabled) when another tool takes the primary button. Keys X, W, H, Z, R, A, S, C and the arrows are taken.
  - Selectors in `voxel` space use `dicomVolume`'s or `readVolumeFile`'s geometry with `worldToIndex`.
  - The labelmap geometry is `volume-v1` §6; `geometryOf` in `volumeFile.ts` is the reader side.
- **Not volumes yet:** enhanced or multi-frame DICOM (per-frame positions are not in `AssetMeta`), and series with several volumes (echoes, phases) show as stacks. 4D NIfTI shows its first volume. NRRD `hex`/`bzip2` encodings are refused.
- **Stack fallback in linked cells:** a non-volume DICOM series in a protocol cell shows a stack that does not follow linked navigation.
- **Seed:** the demo project has no multi-sequence study. Add one (four `ctSeries` with `modality: "MR"` and a `t1-t1c-t2-flair` entry) when the seed manifest next changes.
- **`SeriesMeta.geometry`** is still not written by ingest (WP-22 follow-up). Viewers compute it from the assets, so nothing needs it yet.

**Gotchas**

- Volume tests must wait for `data-loaded="true"`: DICOM slices stream in after the views appear, and unloaded slices read as background.
- A press within a few pixels of a crosshair reference line grabs the line (a drag) instead of jumping; tests click away from the lines.
- In the `plane` layout the root must be a grid (or the view's `section` collapses to zero height and the wheel never reaches the canvas).
- Basic-profile de-identification drops Series Description, so worklist rows read `ct`/`mri`; tests that find series by description use the `clean-descriptors` option.
