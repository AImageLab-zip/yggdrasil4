# WP-63 · Series geometry for NIfTI and NRRD; SDK volume formats

- **Status:** todo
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

*Written by the session that executes this WP.*
