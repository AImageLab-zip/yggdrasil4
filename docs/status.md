# Status

**Feature complete** (15 October 2026). Every planned feature is built: the MVP (Phase 1), the pre-review hardening (Phase 1b) and parity with Yggdrasil 3 plus the Phase 2 additions (Phase 2, with the plugin catalog from Phase 3). The cryptography review (gate G2) passed on 10 October 2026 (`docs/security/README.md`). The work packages that built it are in the git history (`git log -- docs/plan`); their decisions live in `docs/architecture.md`.

**Next:** a final human review of the whole platform, then the first release.

## Known limits

Built on purpose this way, or left for later. A change that closes one removes it from this list.

**Viewer, formats and ingest**

- Volumes: enhanced multi-frame instances holding several volumes, and cine series whose trigger times differ from slice to slice, open as stacks; GE and Philips private diffusion directions are not read.
- Video: AVI, fragmented MP4 and HEVC without a platform decoder are refused; videos and slides over 2 GiB are refused (ingest holds the whole file). The player has no timeline drawing intervals and tags, and no in/out keys.
- Slides: tiled or striped pyramidal TIFF (SVS, OME-TIFF, generic), DICOM-WSI and multi-plane stacks are read as they are. NDPI, MIRAX and Aperio JPEG 2000 tiles are refused with a message to convert first (nothing is transcoded at ingest); DICOM focal planes and optical paths are not shown as planes. No minimap or rotation.
- Ultrasound: no Doppler or M-mode measurements; no 3D/4D (Enhanced US Volume).
- Meshes: no face sets, geodesic brush, surface measurements or textured display.
- Signals: EDF+D, WFDB multi-segment and formats 8, 310, 311 and FLAC are unsupported; no import of EDF+ or `.atr` annotations as proposals; no EEG montages or ECG interval measurements.
- Thumbnails only for series the browser previews as pictures: none for NIfTI/NRRD, video, slides, meshes or signals, and none for series uploaded before thumbnails existed.
- Pixel masks: not for compressed pixels, single images, video frames or slides; OCR is English only.
- The wizard's preview has no samples for video, slides and ultrasound.
- Safari and physical tablets are untested.

**Annotation and statistics**

- No consensus for shapes or region tasks; the worklist shows no per-reader status.
- Other readers' stored measurements are not marked stale after a calibration change; no drawing tool for oriented cuboids.
- Attachments have no preview.
- Video masks: no copy of the previous frame's mask, no interpolation between frames.
- Voice: no dictation in clinical forms or region tasks.
- Manifest edits: patients' clinical form answers are surveyed without the stale-survey check; very large migrations are not chunked.
- Statistics: no weighted kappa, confidence intervals or ICC; region tasks show counts only.

**Processors**

- Processors cannot write masks on video or ultrasound frames, or attach files to a patient or study.
- Interactive assist works on volumes only, with point prompts.
- Stacked processors run automatically once per target: a later change to their inputs (a corrected segmentation) needs a manual run. Automatic runs start only while a member allowed to run processors has the project's workspace open.
- The algorithms themselves (SAM click-to-segment, Whisper dictation, defacing, TotalSegmentator on a body CT) are the owner's, on a GPU machine; the repository has their descriptors and documentation.

**Export**

- DICOM SEG: not for enhanced multi-frame instances, video frames, or sources without a Frame of Reference UID. DICOM SR: not for study- or patient-level answers, text answers, or 3D and oriented boxes. COCO has no keypoints or lines; BIDS has no CT/PET or NIfTI series.
- Archived annotations, and tasks the current manifest dropped, are not exported or included in snapshots; no subset snapshots.

**Command line (`ygg`)**

- Does not adopt existing series on a re-upload; no clinical form values from CSV; no release binaries per platform yet.

**Keys and console**

- Operators' processor keys are pasted, with no enrolment flow; catalogs are not signed. Device approval polls.

**Languages**

- The Italian texts await a review by a native-speaking clinician or researcher. Catalog plugins and the docs site's global description stay English.

## Owner's actions

- **Final human review** of the whole platform, then the first release: tag `vX.Y.Z` (runs `release.yml`), make the GHCR packages public, check `cosign verify`, `gh attestation verify` and `deploy/reproducible.sh`. The G2 and specs tags (`g2-review-1`, `specs-v1.4.0` at `89616cb`; `docs/security/README.md`) go with it.
- **Deployment** (`apps/landing/src/content/docs/docs/install.mdx`): the machine, DNS, SMTP, the off-site backup (excluding the bucket's `exports/`), and the settings in `deploy/.env`: operator, terms date, and the privacy notice's details from the DPO (`YGG_PRIVACY_*`, then `YGG_PRIVACY_DATE`).
- **Processor SDK on PyPI** (optional): until it is published, operators install it from a checkout (`pip install ./sdk/python-processor`). To publish: create the `yggdrasil-processor` project's trusted publisher on PyPI for `sdk-release.yml` and a `pypi` environment in the repository, then push `sdk-vX.Y.Z`.
- **Processors:** implement and publish them in the console's catalog.
- **GitGuardian:** exclude `specs/ygg1/vectors/` once the repository has moved to its new account.
- **Open placeholders:** partners, sponsors and funders (for those who want to help); the CITATION.cff authors and a DOI once Yggdrasil 4 is published.
- **Deployment and CI checks not built:** the production smoke loading a catalog plugin, IPv6 and userland-proxy tests, direct-mode external S3 exercised end to end.
