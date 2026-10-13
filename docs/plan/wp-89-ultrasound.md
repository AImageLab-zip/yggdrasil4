# WP-89 · Ultrasound stills and cine loops

- **Status:** done-with-followups
- **Phase:** 2 (item 9, [later-phases.md](later-phases.md))
- **Depends on:** WP-87
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 9 and the owner's decisions there first)

## Goal

Ultrasound images and cine loops are uploaded and annotated.

## Scope

- DICOM US (single and multi-frame) and MP4 cine; de-identification including burned-in region handling hints; calibration from DICOM regions.
- Cine player reusing WP-87; annotation on frames.

## Out of scope

Doppler analysis.

## Acceptance

- E2E: a synthetic US DICOM and a cine loop are uploaded, viewed and annotated.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**Status: done-with-followups** (13 October 2026, one session). Everything in scope is built: DICOM US (single and multi-frame) and MP4/WebM cine loops in a new plugin, de-identification with the review's burned-in text hints, calibration from the Sequence of Ultrasound Regions, the WP-87 player playing DICOM cine loops, and annotation on frames. The `keys.spec.ts` flake ("a device key whose slot is gone…") is fixed too. `docs/architecture.md` §26 is the design record.

### What exists now

- **Contracts 1.15.0** (additive; changelog in `specs/README.md`): `entity-meta-v1` `DicomAssetStructure.frameTime`, `frameTimeVector`, `ultrasoundRegions` (`UltrasoundRegion`); `common/v1` Measurements `scale` `region`; `native-v1.md` §9 covers ultrasound frames' masks. Fixtures `entity-meta-v1` `valid/asset-dicom-ultrasound.json`, `invalid/asset-dicom-frame-time-zero.json`, `invalid/asset-dicom-region-no-bounds.json`; `ygg.geometry.line` body `valid/measurements-region.json`.
- **Plugin `plugins/modality-ultrasound`** (`ygg.ultrasound@1`, `ULTRASOUND_INGEST`, layout `cine` = `StackViewer`, selector spaces `pixel` + `media-time`), registered in `apps/web/src/plugins.ts`, the E2E stub ingest worker, `deploy/docker/api.Dockerfile`, `test_manifests.py`, `catalog.test.ts`. The server's `tasks.framed` and the web's `framedTask`, the wizard's frame-rate field and the `video-mask-level` rule pick it up through `media-time` with no code change.
- **Ingest** (`packages/ingest`): `structureOf` records `frameTime` (Frame Time, else 1000 / Cine Rate, else 1000 / Recommended Display Frame Rate), `frameTimeVector`, `ultrasoundRegions`; `IngestConfig.fileRiskFlags` (a cine movie is flagged `ultrasound` and `video`); `US` entry words in `match.ts`; `AssetReview.scan` (`@yggdrasil/plugin-api`: columns, rows, regions) from the de-identified header. Test: `pipeline.test.ts` "ultrasound (WP-89)".
- **Synthetic data:** `scripts/seed/synthetic.ts` `ultrasoundDicom` (still or cine, a white "burned-in" band above a region calibrated at 0.5 mm/pixel), `ULTRASOUND`, `ultrasoundValue`.
- **Viewer** (`packages/cornerstone`): `stack.ts` `dicomCine`/`Cine`/`ASSUMED_FRAME_RATE`; `StackViewer` keeps a timing per video and DICOM asset, publishes the position (asset, frame within it) for every one, shows `VideoBar` for the timed loop on screen (offset into the stack), starts a one-loop series at frame 0, and draws the calibrated regions (`data-guide="stack-regions"`); `ShapeOverlay` measures inside a region (`regionMeasures`) and allows series-level pixel shapes on a series of one multi-frame instance; `measure.ts` `calibratedRegion`, `regionOf`, `regionMeasures`, `REGION`. Tests in `measure.test.ts`, `stack.test.ts`.
- **Web:** `upload/ReviewView.tsx` `ScanHints` (`data-guide="upload-review-scan"`: a sketch of the frame with the outside shaded, and the bounds in words), a longer `ultrasound` flag text; guide steps `stack-regions` (`guide.workspace.regions`) and `upload-review-scan` (`guide.upload.scanRegions`, on projects with an ultrasound entry); the player's guide text names cine loops.
- **E2E** `apps/web/e2e/ultrasound.spec.ts` (the acceptance).
- **Docs:** architecture §26, later-phases item 9, landing `annotate.md` and `privacy-security.md`.

### Verification

- `make check`: green (web 575 passed, 1 skipped; cornerstone 197; ingest 41; pytest 1738 passed, 8 skipped).
- `e2e/ultrasound.spec.ts` alone: passed. Upload of a DICOM cine (20 frames, 10 fps), a still and an MP4 through the real ingest: every series flagged, the review's scan hint text and axe; stored files keep `frameTime` and the region, without the patient's name; the cine plays (frame 1 of 20, 0:02.000), steps between the frames a task annotates at 2 FPS (pixel values per frame), plays and pauses; a line 20 pixels long in the region stores `{scale: "region", length: 10 mm}` on frame 5; a mask of frame 6 (envelope `frame` 5); the still has no bar, its line is 10 mm and its mask frame 0; the MP4 plays and its line is 20 px; after a reload the line and mask are back on frame 6; no plaintext Blob or URL, no page errors.
- `CI=1 make e2e`: 176 passed, 3 skipped (opt-in), the keys flake included.

### Decisions (taken without the owner, as the session's standing guidance asks)

- **A plugin of its own** (`ygg.ultrasound`), not US added to `ygg.image2d` and MP4 left to `ygg.video`: its frames are annotated like a video's (`media-time`: per-frame masks, annotation frame rates), which radiograph entries must not get, and one entry takes whatever the scanner exported.
- **Nothing converted or masked at ingest:** DICOM cine loops stay multi-frame instances, movies stay movies; burned-in text is pointed at (the regions' bounds and the band above them), not removed, since rewriting pixels would re-encode compressed frames and is item 12's mask tool.
- **Timing:** Frame Time Vector, else Frame Time, else Cine Rate, else Recommended Display Frame Rate; a multi-frame instance with none stays a plain stack (enhanced CT and MR frames are slices, not time) and its published frame times assume 30 FPS.
- **Calibration:** only regions of 2D format with centimetre units both ways; a shape must lie entirely inside one (the first in the scanner's order); anisotropic deltas are applied before measuring; a pixel spacing, when the image has one, still wins. New scale `region` so tables say where millimetres came from.
- **Stills take frame 0** of the per-frame mask model rather than a second mask model for ultrasound.

### Follow-ups

- Doppler and M-mode measurements (out of scope), and masking burned-in text (item 12).
- 3D/4D ultrasound (Enhanced US Volume) and a wizard preview sample.
- Processors still cannot write per-frame masks (WP-87 follow-up), so none for ultrasound either.
- Italian texts of the new messages (WP-80).

### Gotchas

- The player's position is now published for every DICOM image (stills at frame 0), not only videos: consumers must keep matching the series (and asset) they show.
- `upload.scan` was already a guide message ID (the drop step): the review hint's guide text is `guide.upload.scanRegions`.
