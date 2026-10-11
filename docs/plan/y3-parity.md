# Feature parity with Yggdrasil 3

Surveyed on 10 October 2026 at the owner's request ("at least feature parity"). The survey read the Yggdrasil 3 code (`AImageLab-zip/Yggdrasil`) only to list what it supports; nothing was copied. Gate G3 ("the Yggdrasil 3 projects have been re-uploaded", [later-phases.md](later-phases.md)) needs every **gap** below closed, or dropped by the owner.

Yggdrasil 3 is narrower than its file pickers suggest. It has no DICOM path at all (its browser DICOM converter was removed), no ultrasound, XA, mammography, signals or documents, and never had DICOM SEG, RTSTRUCT, SR or COCO export. Its modalities come from four domains: maxillofacial (CBCT, intraoral photos and scans, teleradiography, panoramic), brain MRI, laparoscopy video and urology (prostate MRI, whole-slide images, confocal endomicroscopy).

Status: **has** (Yggdrasil 4 covers it), **planned** (a Phase 2 item of [later-phases.md](later-phases.md) covers it), **gap** (added to Phase 2 by this survey: the "P" items of the parity epic), **later** (owner's decision to leave it for a later release).

## Input modalities and formats

| Yggdrasil 3 | Yggdrasil 4 | Status |
| --- | --- | --- |
| CBCT volume (`.nii.gz`) | `ygg.volume` (CT, MR, CBCT, PET; DICOM, NIfTI, NRRD) | has |
| Brain MRI T1, T1c, T2, FLAIR in a four-view grid | `t1-t1c-t2-flair` hanging protocol, linked navigation | has |
| Prostate mpMRI (NIfTI) | `ygg.volume` | has |
| Teleradiography and panoramic pictures (JPEG, PNG) | `ygg.image2d` (also DICOM CR, DX, MG, IO, PX) | has |
| Intraoral photos, several per patient | `ygg.image2d`, several assets per series | has (HEIC: Phase 2 item 12) |
| MetaImage `.mha`/`.mhd`, a raw `.nii`, a volume inside a zip or tar | NIfTI, NRRD, DICOM only | gap: P1 |
| A segmentation uploaded with the images and shown over them (brain tumour NIfTI, slide GeoJSON) | masks enter only as processor proposals | gap: P2 |
| Raw archive attached to a patient (`.zip`, `.tar`, `.7z`) | none (the attachment annotation type is Phase 2 item 13) | gap: P3 |
| Intraoral scans (STL, OBJ, PLY) | none | planned: item 10 |
| Surgical video (MP4, AVI), frame-accurate | none | planned: item 8 (AVI added by P4) |
| Whole-slide images (SVS, TIFF; NDPI and MRXS detected) and the JPEG/PNG to pyramidal TIFF converter | none | planned: item 7 (NDPI, MRXS and flat-picture conversion added by P5) |
| Confocal laser endomicroscopy (TIFF, SVS in the slide viewer) | none | gap: P5 (was Phase 3 in spec §5) |
| Audio voice captions | none | planned: item 1 |
| Panoramic reconstructed from a CBCT (arch fit, curved MPR, MIP or ray sum) | none | gap: P6 |
| Photo editing (crop, mirror, rotate; shapes follow) | display transform in the series metadata (WP-85) | has |

## Annotation types and tools

| Yggdrasil 3 | Yggdrasil 4 | Status |
| --- | --- | --- |
| Classification, free text, notes | classification (single, multi, boolean, ordinal, show-if), text, number with unit | has |
| Points and landmarks, rectangles | `ygg.geometry.point`, `ygg.geometry.box` (2D and 3D) | has |
| Polygons | `ygg.geometry.polygon` with holes and vertex edits | has (spline smoothing: P8) |
| Volume segmentation (Yggdrasil 3 only displayed it) | 3D and 2D labelmaps: brush, eraser, threshold, region grow, interpolation | has, ahead |
| Pipeline predictions, accepted or corrected | processors and proposals: accept, edit, reject, auto-accept | has (the dental models are not ported: P10) |
| Undo, revisions, conflict handling | undo stack, revisions, "Keep mine / Use saved" | has |
| Length, angle, ellipse and circle ROI, freehand, polyline, text label | none | planned: item 13 |
| Bidirectional, probe (HU readout), ROI statistics (mean, SD, area), Cobb angle; stored measurement values with units | none | gap: P9 |
| Known-length calibration of pictures (mm per pixel) | pictures carry no pixel spacing | gap: P9 |
| Tooth segmentation from an FDI tooth grid; IOS landmarks (10 per tooth); panoramic arch spline | generic polygons and points | gap: P10 (FDI grid, dental templates), P6 (arch), item 10 (mesh landmarks) |
| Video 2D labelmaps with overlapping, typed regions; temporal markers | none | planned: item 8 (overlapping layers added by P4) |
| SAM2 point prompts with propagation | none | later: interactive AI tools (owner, 10 October 2026: a future release) |
| Live voice-caption transcription with an editable transcript | none | planned: item 1 |
| Report template checklist per domain | clinical forms and tasks | gap: P11 |
| MIP and attenuated MIP render modes | MPR and composite 3D presets | gap: P12 (with the labelmap in the 3D view) |

## Workflow and export

| Yggdrasil 3 | Yggdrasil 4 | Status |
| --- | --- | --- |
| One shared annotation set per patient | per-reader annotations, review, region tasks, autosave | has, ahead |
| Video NPZ mask stacks, panoramic PNGs, landmark JSON, voice-caption reports | native export, CSV/JSON/Parquet tables, NIfTI labelmaps | gap: exporters of P4, P6, P10 and item 1 |
| Export shared with "any signed-in user" or publicly | expiring link, optionally with a code; admins only | has, by design (decision 7: exports are admins' and expire) |

## Gaps added to Phase 2 (parity epic, P1–P12)

**Narrowed by the owner on 11 October 2026:** only P5, P7 and P9 stay; P4's video needs moved to Phase 2 item 8 without the NPZ export; P6 is a processor the owner aligns later; P1, P2, P3, P8, P10, P11 and P12 are dropped (a standard annotation view for every modality, no domain-specific tools). Gate G3 is to be redefined.

- **P1** MetaImage (`.mha`, `.mhd` + raw) and volumes inside zip or tar archives at ingest; the raw `.nii` repair Yggdrasil 3 did.
- **P2** Import of existing annotations by members: a NIfTI mask as a labelmap annotation (grid check against the series), GeoJSON on slides (with item 7); imported work is the member's own draft, not a proposal.
- **P3** Raw archives attached to a patient (encrypted like any asset, never parsed), with the attachment type of item 13.
- **P4** Video: AVI at ingest, overlapping typed region layers, NPZ mask export (with item 8).
- **P5** Slides: NDPI and MRXS, flat JPEG/PNG to pyramidal TIFF, confocal endomicroscopy in the slide viewer (with item 7).
- **P6** Panoramic reconstruction from CBCT: arch spline (annotated or proposed), curved MPR, MIP and ray-sum renderings, exported as pictures.
- **P7** Picture editing (crop, mirror, rotate) stored as a transform, so shapes follow and the encrypted original is untouched. Done in WP-85.
- **P8** Spline smoothing of polygons (tension spline).
- **P9** Measurements: bidirectional, probe, ROI statistics, Cobb angle, with values stored in the annotation; known-length calibration of pictures. Done in WP-83.
- **P10** Dental helpers: an FDI tooth grid for label selection, manifest templates for the maxillofacial tasks (tooth outlines, IOS landmarks, occlusion), and the AImageLab dental models as "Made by AImageLab" processors (Phase 2 item 21).
- **P11** A reading checklist panel per task (report template), and its export.
- **P12** MIP and attenuated MIP render modes; labelmaps in the 3D view.
