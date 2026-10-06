# Later phases (backlog)

These epics follow the MVP (spec §18) and **Phase 1b** (pre-G2 hardening and completion, `README.md`): none of them starts before Phase 1b is done and G2 has passed. Each one is broken into session-sized WPs, in the same format as `wp-NN-*.md`, when the previous gate passes. Items deferred from the MVP are listed here so they are not lost.

## Gate G2 — external cryptography review

Real patient data is allowed on the hosted service only after the review of the WP-37 package has passed and its findings are fixed. Phase 1b first fixes the findings of our own review (`docs/security/internal-review-2026-10.md`) and completes Phase 1, then the owner sends the package.

## Phase 2 — Parity and migration

1. **Voice captions:** push-to-talk Opus recording as an annotation type, plus a Whisper transcription processor ("right after" the MVP types, spec §18).
2. **Export: moved to Phase 1b** (owner decision, 6 October 2026; WP-54b to WP-54g, `docs/architecture.md` §18). Exports are asynchronous jobs packaged by an export worker, not in the browser; Phase 1b ships the Yggdrasil Native Export, CSV/Parquet/JSON for classifications and forms, NIfTI labelmaps and the dataset card. What stays here: a public **exporter plugin API** for the export worker (Python entry points, the contract the built-in formats use), the export of Phase 2 modalities as they land (video originals, OME-TIFF, GeoJSON for slides), and exports of dataset snapshots (item 6).
3. **`ygg` CLI** (TypeScript compiled with Deno): **bulk upload only**, reusing `@yggdrasil/deid` and `packages/crypto`. `ygg export` is dropped: the export worker replaces it, and an export downloads with any HTTP client that resumes (`curl -L -C - -O <link>`). A small download helper for multi-part exports (fetch every part, resume, check the SHA-256s) may be added if users need one.
4. **Standard exports, as exporter plugins running in the export worker:** DICOM SEG (including Label Map Segmentation, Sup 243) and DICOM SR (TID 1500); dataset layouts for nnU-Net, BIDS, MONAI, COCO and Hugging Face. They read the same granted objects as the native export and stream into the same archive parts.
5. **Multi-reader review:** per-reader annotations and consensus rules (majority vote, STAPLE for masks, adjudicator).
6. **Dataset snapshots:** frozen releases with consensus applied, reproducible from revisions.
7. **Whole-slide images:**
   - formats: DICOM-WSI, pyramidal TIFF, OME-TIFF, SVS (converted in the browser with wasm-vips);
   - viewer: OpenSeadragon or OpenLayers + geotiff.js;
   - chunk-range tile reads, `slide` selectors, GeoJSON export.
8. **Video:** endoscopy and laparoscopy MP4/WebM, frame-accurate with WebCodecs; temporal annotations (interval, frame tag).
9. **Ultrasound:** stills and cine loops (DICOM multi-frame, MP4).
10. **Surface meshes:** STL, PLY and OBJ with VTK.js; `mesh` selectors.
11. **Signals:** ECG and EEG (DICOM waveform, EDF, WFDB) with a canvas waveform renderer; signal intervals.
12. **Pixel privacy tools:** OCR (tesseract.js) highlighting, a rectangle mask tool across series, and a head CT/MRI defacing processor. Also HEIC support.
13. **Remaining annotation types:** line, angle, ellipse, freehand, polyline, 3D box and oriented box, ontology terms, relations, attachments.
14. **Trusted-device approval:** recovery option C, with QR re-wrap between devices.
15. **Annotation signatures:** authors sign annotations with Ed25519.
16. **Observability:** OpenTelemetry traces and metrics.
17. **Yggdrasil 3 re-upload guide**, and the re-upload of v3 projects through the new client.
18. **Thumbnails** generated at ingest for worklists, and **example images** in label guideline cards (deferred at G1: thumbnails need one more asset role, and example images are not patient data although every asset belongs to a patient's series; `docs/architecture.md` §15, deviation 8).
19. **Annotation migration:** archive or migrate annotations so a manifest edit can remove a label, option or task in use (WP-16b only blocks it).

**Gate G3:** the Yggdrasil 3 projects have been re-uploaded.

## Phase 3 — Ecosystem and 1.0

- Plugin catalog and processor catalog (AImageLab GPU processors as explicit per-project opt-ins).
- Institutional SSO (OIDC/SAML) replacing the OTP step only.
- Italian UI (translation catalogs and RTL readiness checks).
- Interactive AI tools: SAM-style click-to-segment processors over a persistent connection.
- Helm chart for Kubernetes.
- Zenodo DOIs for snapshots; read-only DICOMweb and FHIR ImagingStudy through a local key-holding gateway.
- 1.0 release.

## Still open in the spec (§18)

- Write the terms of use: drafted in WP-54 (marked draft, pending the owner's and the DPO's review).
- Who performs the external cryptography review, and when.
- Will AImageLab offer shared GPU processors, and on what terms?
