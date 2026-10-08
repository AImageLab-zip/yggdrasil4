# WP-63 · Series geometry for NIfTI and NRRD; SDK volume formats

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: processors)
- **Depends on:** WP-42 (SDK parser limits), WP-49 (SDK changes); after WP-54g (the last export WP)
- **Spec:** §5, §10; `specs/geometry/volume-v1.md`; `specs/data/entity-meta-v1`; `docs/architecture.md` §3 (Series geometry), §12

## Goal

Processors can load every volume series a member can upload: NIfTI and NRRD series carry their geometry, and the SDK reads multi-frame DICOM and NRRD.

## Inputs from earlier WPs

- WP-31: the uploading client computes a DICOM series' canonical geometry (`dicomVolume`, `@yggdrasil/cornerstone/geometry`) and re-encrypts its `enc_meta` with it (`PATCH`); NIfTI and NRRD series get none, so `load_series` (`sdk/python-processor/src/yggdrasil_processor/volumes.py:130`) cannot load them (WP-22, 24, 31, 37 handoffs). WP-31 suggested computing it at upload from the file header, or letting the SDK fall back to the file's own affine.
- WP-30: `volumes.load_series` handles single-frame DICOM series (`_dicom_series`) and NIfTI (`_nifti_series`), not multi-frame DICOM or NRRD.
- WP-42: bounded inflation and shape checks in `volumes.py`. WP-47: entity metadata is context-bound (v1.1), so the `PATCH` writes the next revision.

## Scope

- At upload, compute the canonical geometry of NIfTI and NRRD series from the header (`volume-v1.md` §3) without decoding twice, and write it into the series' `enc_meta`.
- The SDK loads NRRD series and multi-frame DICOM (Enhanced CT/MR per-frame positions) on the canonical geometry, with the WP-42 bounds.
- Existing series without geometry: the SDK falls back to the file's own affine when the series has exactly one NIfTI or NRRD asset, and says so in the job log.

## Out of scope

Viewing multi-frame DICOM as a volume (WP-66).

## Acceptance

- Vitest: the geometry computed from a NIfTI and an NRRD fixture matches `volume-v1.md`'s canonical form (oblique and left-handed cases included).
- SDK tests: `load_series` returns aligned volumes for NRRD, multi-frame DICOM and NIfTI series, matching the TypeScript geometry (shared fixtures).
- E2E: upload a NIfTI series, run the threshold processor on it with `ygg-processor run --once`, accept the proposal.
- `make check` and `make e2e` are green; the SDK suite passes on Python 3.10–3.14.

## Handoff notes

**What exists**

- **Header geometry** (`packages/cornerstone/src/volumeFile.ts`, new subpath `@yggdrasil/cornerstone/volume-file`): `readVolumeGeometry(file, format)` gives a NIfTI-1/2 or attached NRRD file's canonical geometry (volume-v1 §4, §5) from its header alone. A gzipped NIfTI is fed to `DecompressionStream` in 64 KiB pieces until its 540 header bytes are out (`gunzipHead`), so no voxel is inflated or decoded; a 4D file (a dimension past the third other than 1) fails `unsupported`. `readNifti` and `readNrrd` now share `niftiHeader`, `niftiGeometry` and `nrrdGeometry` with it, so the viewer and the upload compute the same geometry.
- **Upload** (`apps/web/src/upload/run.ts`): each prepared NIfTI or NRRD asset's geometry is read from the de-identified bytes before sealing (`fileGeometry`) and kept with its metadata (`UploadRun.assetMetas[…].volume`, dropped on Lock like the rest and re-read on resume). A series of exactly one such file gets that `geometry` in its `enc_meta`, written with the same revision-1 `PATCH` as DICOM series (`rewriteMeta`). Files that are not one v1 volume (sheared, 4D, another space or datatype) get none.
- **Shared vectors** `specs/geometry/vectors/volume-v1.json`, written by `packages/cornerstone/scripts/gen-volume-vectors.ts` (`pnpm --filter @yggdrasil/cornerstone gen`, part of `make gen`; ignored by Biome like the YGG1 vectors): seven files built from a chosen geometry (NIfTI-1 sform oblique gzipped; qform with qfac −1, left-handed; qform half-turn, quaternion a = 0; pixdim only in metres, big-endian; NIfTI-2 sform in micrometres, big-endian float32; NRRD RAS oblique gzip; NRRD LPS left-handed big-endian raw) with voxel `base + i + 7j + 31k`, and one DICOM series' placement (five oblique slices out of order). Read by `packages/cornerstone/tests/vectors.test.ts` and `sdk/python-processor/tests/test_volume_vectors.py`. `volume-v1.md` links them (informative), `specs/README.md` Unreleased lists them.
- **SDK** (`sdk/python-processor/src/yggdrasil_processor/volumes.py`):
  - `load_series(series, job=None)` reads NIfTI, attached NRRD (raw, gzip, text; parsed by the SDK, no new dependency) and DICOM: single-frame instances or the frames of enhanced multi-frame objects, each frame placed by the Per-frame Functional Groups (Plane Position) and the per-frame or shared Plane Orientation, Pixel Measures and Pixel Value Transformation, falling back to the top-level attributes.
  - `nifti_geometry(header)` is the §4 reading from the header fields (sform, qform, pixdim; `xyzt_units`), used by `aligned` / `read_aligned` too; `dicom_geometry(slices, rows, columns, thickness)` is §3 with `dicomVolume`'s checks; `file_geometry(asset)` is a NIfTI or NRRD header's geometry.
  - With a geometry in the metadata, every file must lie on it: NIfTI and NRRD headers are compared before voxels are read, DICOM instances must make it (dimensions, then `same_as`), and frame sizes and counts are checked before any frame is decoded.
  - **Fallback:** a series without a geometry uses its one NIfTI or NRRD file's own, or what its DICOM instances make, and logs a `warning` line ("series … has no volume geometry in its metadata: using the geometry its NIfTI file declares"). Bounds then come from the file: 2 GiB of declared voxels, DICOM frames at most 16384 a side, NRRD gzip inflated to the declared size plus 64 KiB.
  - The threshold and TotalSegmentator examples pass `job`. README and the docs site's `processor-sdk.mdx` updated.
- **Tests:** Vitest `vectors.test.ts` (10: each file's header and full read against the vector geometry, within §6 tolerances, and its voxels; the DICOM placement through `dicomVolume`; a 4D header refused); SDK `test_volume_vectors.py` (10: each file through `file_geometry`, `load_series` on the metadata geometry and by fallback with the log line, a mask round trip, a moved geometry refused; the DICOM series as single-frame files, as one Enhanced CT on the metadata geometry and by fallback; an Enhanced CT without per-frame positions refused; duplicate and bent slices; a one-slice series); `test_bounds.py` (+3: an NRRD gzip bomb with and without a geometry, an NRRD header larger than the geometry, a 30000² frame without a geometry, all under 16 MiB peak); E2E `processors.spec.ts` "a NIfTI series: its geometry is written at upload, the processor reads on it" (the left-handed qform phantom gzipped, uploaded through the real ingest; the on-upload job run with `ygg-processor run --once` logs no fallback warning; the proposal is accepted and its mask lies on the file's geometry). The register-dialog steps moved into `registerThreshold`, and the run into `runThreshold`.
- **CI:** `ci-sdk.yml` also runs on `specs/geometry/**`.

**Verification** (this session)

- `make check`: green (pytest 1272 passed, 7 skipped; Vitest web 416, cornerstone 102, the other suites unchanged; lint, typecheck). `make gen`: no drift.
- SDK suite on Python 3.10 and 3.14 (`uv run --isolated --no-project --python 3.x --with "./sdk/python-processor[volumes,export,parquet]" --with pytest pytest sdk/python-processor/tests`): 469 passed, 1 skipped on both before the last two SDK tests were added; the volume tests were re-run after.
- `CI=1 pnpm --filter @yggdrasil/web exec playwright test e2e/processors.spec.ts --retries 0`: 4 passed, then the new test failed on a too strict log check (the runner's own "uploading 1 assets and 1 results" line); fixed, and the NIfTI test passed again on its own. Full `CI=1 make e2e`: 131 passed, 2 skipped (opt-in), 1 flaky (`projects.spec.ts` guides test, passed on retry; unrelated to this WP).

**Deviations and decisions**

- **Multi-frame DICOM series get no geometry at upload.** Their per-frame positions are not in the asset metadata (WP-66 adds them), so the uploader cannot compute it from what it records; the SDK computes it from the frames instead (the fallback, with its log line). The fallback was thus extended from "one NIfTI or NRRD file" to DICOM series too; for single-frame DICOM it only applies to series the uploader left without a geometry, which `dicom_geometry` then refuses for the same reasons unless they predate WP-31.
- **DICOM instances are checked against the metadata geometry**, not only sorted by its normal: an instance off the geometry fails ("the instances make another geometry than the series' metadata"). For a one-slice series the slice spacing is taken from the metadata, since the web app's `dicomVolume` uses 1 where §3.4 says Slice Thickness.
- **The SDK no longer uses nibabel's `affine`** for NIfTI files: it differs from §4 for files without a transform (nibabel centres them) and ignores `xyzt_units`. Files nibabel wrote with an sform in millimetres (TotalSegmentator's) read the same as before.
- **4D NIfTI files get no geometry** at upload (they are WP-67's), although the viewer shows their first volume.

**Follow-ups**

- WP-66: record per-frame positions at ingest and let `dicomVolume` (and so the upload) compute multi-frame geometry; then the SDK's multi-frame fallback warning disappears for new uploads. `dicomVolume` uses spacing 1 for a one-slice series instead of Slice Thickness (§3.4), because the asset metadata lacks it.
- Existing NIfTI and NRRD series in dev data (and the play instance, not touched) have no geometry: processors read them through the fallback; re-uploading writes it. There is no back-fill.
- The NRRD upload path (header geometry into the series) is covered by Vitest and the shared vectors, not by an E2E upload.

**Gotchas**

- The prepared asset's `ArrayBuffer` must be read before `sealAssetSource`, which may hand it to the crypto worker.
- nibabel picks gzip by file name: the vector tests name files `.nii.gz` from the gzip magic.
- The SDK runner writes its own log line ("uploading N assets and M results") after the function's, so a job's log has at least two lines.
