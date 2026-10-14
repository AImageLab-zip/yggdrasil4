# Later phases (backlog)

These epics follow the MVP (spec §18) and **Phase 1b** (pre-G2 hardening and completion, `README.md`): none of them starts before Phase 1b is done and G2 has passed. Each one is broken into session-sized WPs, in the same format as `wp-NN-*.md`, when the previous gate passes. Items deferred from the MVP are listed here so they are not lost.

## Gate G2 — external cryptography review

Real patient data is allowed on the hosted service only after the review of the package in `docs/security/` has passed and its findings are fixed. Phase 1b fixed the findings of our own review (`docs/security/internal-review-2026-10.md`) and completed Phase 1 (WP-38 to WP-78); the owner now tags the revision, sends the package and tracks each finding (`README.md`, "Owner's actions"). G2's findings come first after it, before any Phase 2 epic.

## After G2 — what Phase 1b left open

WP-106 and WP-107 close the feature and bug items below; the deployment and CI items wait with the release work (owner, 11 October 2026).

Collected by WP-78 from the handoff notes of WP-38 to WP-77, so that nothing lives only there. Each item names the WP whose notes give the detail. None blocks G2; the review may reorder them. Gotchas (how things work) stay in the handoff notes.

**Security and the format**

- Reviewer question 13: derive a separate HMAC key from `K` for `parametersHash` if the reviewers prefer (a vector change; WP-50).
- Clients refusing to write under an epoch older than one seen elsewhere (L19, threat model limit 17; WP-50).
- The SDK verifies no output signature of processor-written inputs (another processor's accepted proposals and masks): an additive `signature` on lease objects (limit 20; WP-49, WP-65).
- Badges and the jobs list name processors from the server's copy (limit 11; WP-48).
- The manifest edit check is not atomic with publishing (limit 12; WP-62): since WP-95 the uses found are migrated or archived in the publishing transaction, but an option, level or label used by an annotation written after the survey is still orphaned silently.
- A lint rule keeping `@yggdrasil/crypto/testing` out of application code (the invariant is not enforced; WP-50).
- Kept key versions (`restore-keys`) have a count limit (five) and no age limit (WP-43).
- Sign-in: stored addresses that fail the strict grammar are only reported by migration `0015`, and `ygg-admin` cannot address them; code requests for absent accounts keep the address in `otp_challenges` and the job's arguments until their purge (an HMAC there if that matters); no test covers a real IPv6 client or a host without the userland proxy; spec §9 still says 6 digits (arch §15 records the deviation) (WP-44).
- A deployment that replaces Caddy's S3 site must send the same inert headers; nothing checks it (WP-38). Upgrading `@cornerstonejs/dicom-image-loader` means re-making its patch and running the decode matrix (WP-38, WP-69).

**Storage and export**

- The orphan sweep selects by `created_at`, so an old pending derived asset can be tombstoned while its creator re-issues the slot: restrict it to complete assets (WP-40).
- Orphan derived assets (an upload that completed before a revision named it) are never purged (WP-51, WP-52).
- An input deleted after its export started fails the export when a later lease rewrites a part that held it (WP-54d).
- The exports list shows a draft another tab is still creating as "Interrupted"; grants list every row of a very large project instead of listing by ID (WP-54f).
- A liveness hint on `GET /v1/export-worker` (WP-54e).
- Export tables use the latest exported manifest version's clinical form; encrypted names of older manifest versions appear as IDs; an E2E of region tasks' tables (WP-54g). Asset-level masks are exported without a grid check (WP-57).
- The privacy notice's DPO items (the DPO, providers, retention, legal bases) are edited in `privacy.mdx`, not build settings like the terms' operator; make them settings if other institutions' installations need it (10 October 2026).
- Legal texts elsewhere than the landing site (`YGG_TERMS_URL`, `YGG_PRIVACY_URL`), and the notices the terms promise (before a project ends, terms changes) sent by the platform rather than by hand (WP-54).

**Annotation**

- Offline, an item not opened before cannot be answered; a saved mask whose download fails offline is reported as a format error and not retried (WP-52).
- A labelmap upload writes the NIfTI again instead of reusing the draft's bytes (WP-51).
- Region tasks: "Keep mine" after a deletion elsewhere leaves the region answers on the old annotation ID; region show-if reads the panel's image, not the shape's own; opening a queued series does not select the shape missing an answer; a processor's region answer on a reader's draft box shows in annotate mode only (WP-55, WP-56).
- Multi-frame images: 2D masks use frame 0 only; a per-frame task model is not designed (WP-57, WP-58).
- Shapes: a hole in progress whose polygon changed elsewhere stays on the device; one undo entry per nudge; moving a vertex can make a polygon cross itself (WP-59). Proposals cannot be jumped to from the panel; voxel shapes are not drawn on series without a canonical geometry; drawn shapes stay patient-LPS (WP-60).
- Touch: not tried on physical tablets (emulation only); no comfortable density on touch devices; one finger cannot pan under a shape in progress (WP-61).
- Manifest edits: a site-scoped admin's form-use counts miss other sites; a hidden task's draft stays until its section is submitted again (WP-62).
- A unit test of the shape label combo box with more than eight labels (WP-77).

**Viewer, formats and ingest**

- Safari is untested (the mapping file's `data:` URL path; WP-41).
- A DICOM frame that fails to load surfaces as an unhandled rejection besides the viewer's message; a compressed frame larger than its header says is bounded only by the browser codecs; a processor calling pydicom or nibabel itself gets none of the SDK's bounds (WP-42).
- A one-slice series uses spacing 1 where the asset metadata lacks Slice Thickness; series uploaded before WP-63, WP-66 and WP-67 have no geometry, frame positions or volumes until re-uploaded (no back-fill); NRRD upload has no E2E (WP-63, WP-66, WP-67).
- Stacks of an enhanced multi-frame instance list frames in file order (WP-66). Cine series without Temporal Position Identifier, diffusion b-values in private tags and enhanced multi-frame instances holding several volumes stay stacks; 4D NRRD is refused; a 4D NIfTI over 2 GiB shows only the volumes within 2 GiB of inflated data; switching volumes re-reads the file (WP-67).
- Analyze 7.5 `.hdr` files; NRRD `LIST` data files with other extensions; a volume cell following a geometry-less stack (WP-68). 12-bit JPEG Extended and JPEG XL fixtures (WP-69).
- Merging series across studies or patients (WP-70). Header-only review of NIfTI and NRRD; matching re-uploads from another device by the server's asset metadata (WP-71).
- De-identification: codes in walked (not cleaned) sequences are still removed; implicit VR private sequences and AT values read as UN are dropped under Retain Safe Private; a cleaned DS/IS kept from UN may be reformatted (WP-72).
- The wizard preview has samples only for `ygg.volume@1` and `ygg.image2d@1`; plugins could declare their own (WP-73).

**Processors**

- TotalSegmentator on a public body CT and on a GPU (needs a dataset download: the owner's call); `MPLCONFIGDIR` for the image's Matplotlib warning; job list filters in the URL (WP-65).
- `--jobs` above 1 runs synchronous functions in threads: functions with global state must guard it (documented; WP-64).

**Keys and console**

- A passkey registered while the keys were locked (or before WP-53) has no key slot, and no page turns a PRF passkey into one; the "Can unlock keys" badge means "has PRF" (WP-53).
- Non-admin members have no page listing the project's key changes; projects that leave the list without being visited keep their cache (WP-74).
- A digest of project request notices; user objects shown by short ID in the instance audit; `ygg-admin reset-identity --remove-passkeys` if operators ask (WP-75).

**Deployment and CI**

- A GitHub-built image has not been compared with a local `deploy/reproducible.sh` build (owner's actions in `README.md`; WP-76). The arm64 smoke has never run: not needed for now (owner, 11 October 2026).
- Direct-mode external S3 (`YGG_S3_UPSTREAM=none`) is documented, not exercised; `deploy/smoke.sh` has pre-existing shellcheck findings (WP-76).
- Action and image pins are updated by hand (no Dependabot or Renovate; WP-45).
- Translations of the tour texts (Phase 2 item 22; WP-77).

## Phase 2 — Parity and migration

1. **Voice captions:** live speech-to-text, plus a Whisper transcription processor ("right after" the MVP types, spec §18). **Owner, 11 October 2026:** the reader speaks and the text streams back in real time from an interactive processor, over the same WebSocket relay as click-to-segment (item 24, WP-86); the server relays ciphertext only. The transcript is the annotation. Keeping the recorded audio is an optional extra the task enables in the manifest, because readers' voices are a new kind of personal data; a task may keep both. **Built in WP-92** (13 October 2026): dictation on free-text tasks through `transcribe` sessions, the `voice` task setting and recordings; the Whisper processor's descriptor and README in `processors/whisper-captions/` (the owner implements the model on a GPU machine).
2. **Export: moved to Phase 1b** (owner decision, 6 October 2026; WP-54b to WP-54g, `docs/architecture.md` §18). Exports are asynchronous jobs packaged by an export worker, not in the browser; Phase 1b ships the Yggdrasil Native Export, CSV/Parquet/JSON for classifications and forms, NIfTI labelmaps and the dataset card. What stays here: a public **exporter plugin API** for the export worker (Python entry points, the contract the built-in formats use), the export of Phase 2 modalities as they land (video originals, OME-TIFF, GeoJSON for slides), and exports of dataset snapshots (item 6).
3. **`ygg` CLI** (TypeScript compiled with Deno): **bulk upload only**, reusing `@yggdrasil/deid` and `packages/crypto`. `ygg export` is dropped: the export worker replaces it, and an export downloads with any HTTP client that resumes (`curl -L -C - -O <link>`). A small download helper for multi-part exports (fetch every part, resume, check the SHA-256s) may be added if users need one. **Built in WP-98** (14 October 2026): `ygg login` (email code, then device approval from a trusted device) and `ygg upload` (the browser's ingest, de-identification and encryption, pseudonyms from the mapping file, resume), compiled with `deno task compile` (`docs/architecture.md` §34).
4. **Standard exports, as exporter plugins running in the export worker:** DICOM SEG (including Label Map Segmentation, Sup 243) and DICOM SR (TID 1500); dataset layouts for nnU-Net, BIDS, MONAI, COCO and Hugging Face. They read the same granted objects as the native export and stream into the same archive parts. **Built in WP-97** (13 October 2026), with the exporter plugin API of item 2: Python entry points `yggdrasil.exporters`, the standard formats as the SDK's own plugins, each validated with its tool's reader (`docs/architecture.md` §18, "As built in WP-97").
5. **Multiple annotators per item** (owner, 11 October 2026: different annotators' opinions are worth more than a single review): a task can ask for several annotators per item; each annotator's answer is kept as their own opinion, side by side, never overwritten by another's; review stays optional. Consensus (majority vote, STAPLE for masks, an adjudicator's choice) is a derived view over the opinions, never a replacement for them.
6. **Dataset snapshots:** frozen releases with consensus applied, reproducible from revisions. **Built in WP-96** (13 October 2026): signed snapshots (YGG1 1.6 §6.4), exports of a snapshot at its revisions, comparison of two (architecture §33).
7. **Whole-slide images:**
   - formats: DICOM-WSI, pyramidal TIFF, OME-TIFF, SVS (converted in the browser with wasm-vips);
   - viewer: OpenSeadragon or OpenLayers + geotiff.js;
   - chunk-range tile reads, `slide` selectors, GeoJSON export.
   - **WP-88 (partial, 12 October 2026):** tiled pyramidal TIFF (Aperio SVS, OME-TIFF, pyramidal TIFF) read as it is, de-identified without moving a byte (label, macro and thumbnail pictures and every text removed), our own canvas tile viewer (no OpenSeadragon; tiles by range, decoded in memory), shapes in `slide` selectors, GeoJSON in every export. Nothing is converted in the browser (owner's guidance, 12 October 2026): NDPI, MIRAX, JPEG 2000 tiles and multi-plane stacks are refused with a message to convert first, and flat JPEG/PNG pictures stay the picture modality's. DICOM-WSI and confocal endomicroscopy stacks remain (`wp-88-slides.md`).
8. **Video:** endoscopy and laparoscopy MP4/WebM (AVI is refused at ingest with a message to convert it first: owner, 12 October 2026), frame-accurate with WebCodecs; temporal annotations (interval, frame tag); **the annotation frame rate is the project's choice** (owner, 11 October 2026): a task sets which frames are annotated, for example one frame per second, and the player steps between those frames; overlapping typed region layers. **WP-87 (done-with-followups, 12 October 2026):** MP4 and WebM upload with container metadata stripped, the WebCodecs player, the task's annotation frame rate, shapes on frames, intervals and frame tags, export; per-frame masks (with their export as image sequences) and AVI remained, and the second session built the masks (one per reader, target and frame) and the AVI refusal (owner's decisions, 12 October 2026).
9. **Ultrasound:** stills and cine loops (DICOM multi-frame, MP4). **WP-89 (13 October 2026):** plugin `ygg.ultrasound` (DICOM US single and multi-frame, MP4 and WebM cine loops, nothing converted), the video player playing DICOM cine loops at their Frame Time, per-frame masks and annotation frame rates as on videos, measurements in millimetres inside the scanner's calibrated regions (Sequence of Ultrasound Regions), and the review's hint of where burned-in text lies (`docs/architecture.md` §26).
10. **Surface meshes:** STL, PLY and OBJ with VTK.js; `mesh` selectors. **WP-90 (13 October 2026):** plugin `ygg.mesh` (STL binary and ASCII, PLY, OBJ, nothing converted: headers, comments and names removed, every mesh flagged `surface`), the VTK.js mesh viewer with its own orthographic camera and picking, landmarks (`ygg.geometry.point` on `mesh` selectors) and painted regions (`ygg.geometry.mesh-region`, a `VertexSet`), export of originals and tables (`docs/architecture.md` §27).
11. **Signals:** ECG and EEG (DICOM waveform, EDF, WFDB) with a canvas waveform renderer; signal intervals. **WP-91 (13 October 2026):** plugin `ygg.signal` (DICOM waveforms, EDF/EDF+/BDF, WFDB records, nothing converted: identification, dates, comments and EDF+ text annotations removed), our own canvas waveform viewer (channels, ECG grid, paper speed, gain, display filters), signal intervals and point events (`ygg.signal.interval@1`, `ygg.signal.event@1`) marked in the viewer or the panel, export with WFDB names kept (`docs/architecture.md` §28).
12. **Pixel privacy tools:** OCR (tesseract.js) highlighting, a rectangle mask tool across series, and a head CT/MRI defacing processor. Also HEIC support. **Built in WP-93** (13 October 2026): OCR in the upload review (Tesseract in a worker), masks applied to every image of a series before encryption (uncompressed DICOM and PNG; compressed pixels refused, not converted), HEIC photos taken as they are, and the defacing processor's descriptor and README in `processors/defacing/` (`docs/architecture.md` §30).
13. **Remaining annotation types:** line, angle, ellipse, freehand, polyline, 3D box and oriented box, ontology terms, relations, attachments. The shapes and measurements are WP-83 (done, 11 October 2026; with P9 of item 20); ontology terms, relations and attachments are WP-84 (done, 11 October 2026).
14. **Trusted-device approval:** merged into WP-108 (owner, 11 October 2026), which also removes recovery codes: sign-in by email code, trusted devices and optional passkeys, start over with admin re-share.
15. **Annotation signatures:** authors sign annotations with Ed25519. **Built in WP-100** (14 October 2026): YGG1 1.7 (§6.5): every member's revision is signed by whoever wrote it (author, migrating admin, consensus reviewer) over its annotation, revision, epoch, target and task, consensus rule, inputs and sealed payload; replay keeps retired keys so earlier work keeps verifying; the server, readers (review: "Author not verified", no Accept) and the export worker verify; exports and snapshots leave unverified ones out (`docs/architecture.md` §35).
16. **Observability:** OpenTelemetry traces and metrics. **Built in WP-101** (14 October 2026): the API, the job worker and the export worker export OTLP/HTTP traces and metrics with allowlisted attributes (route templates, task names, status codes, error classes, counts, durations; never paths, queries, bodies, arguments or messages), and an optional collector runs in Compose (profile `otel`; architecture §7).
17. ~~Yggdrasil 3 re-upload guide~~: dropped (owner, 11 October 2026).
18. **Thumbnails** generated at ingest for worklists, and **example images** in label guideline cards (deferred at G1: thumbnails need one more asset role, and example images are not patient data although every asset belongs to a patient's series; `docs/architecture.md` §15, deviation 8). **Built in WP-94** (13 October 2026): a 128-pixel PNG thumbnail per series whose pixels the browser previews, shown in the worklist; up to four example images per option, level or label, added in the wizard's Guides step and shown on guideline cards; both are encrypted assets (roles `thumbnail` and `example`; architecture §31). Thumbnails of volume files, videos, slides, meshes and signals remain.
19. **Annotation migration:** archive or migrate annotations so a manifest edit can remove a label, option or task in use (WP-16b only blocks it). **Built in WP-95** (13 October 2026): publishing a version surveys the uses, the admin maps each removed option, level or label to one the draft keeps or archives it (tasks removed or redefined, processors' outputs and unreadable uses are archived), and the server applies the migration in the publishing transaction; clinical form answers are mapped or archived the same way; archived annotations stay readable on the project's Archive page and exportable (`docs/architecture.md` §32).
20. **Parity with Yggdrasil 3**, narrowed (owner, 11 October 2026): of the gaps of [y3-parity.md](y3-parity.md) only **P5** (slides: NDPI, MRXS, flat pictures to pyramidal TIFF, confocal endomicroscopy, with item 7), **P7** (crop, mirror, rotate photos as a transform; WP-85, done) and **P9** (measurements and calibration) stay; P4's video needs are in item 8 (its NPZ export is dropped). P1, P2, P3, P8, P10, P11 and P12 are dropped: the platform covers every modality with a standard annotation view, not domain-specific tools. P6 (panoramic from CBCT) is a processor, which the owner aligns with AImageLab's other processors later.
21. **The installation's processor catalog** (owner, 10 October 2026; revised 11 October 2026: every institution that runs Yggdrasil offers its own processors, not only AImageLab). WP-79 (done, 11 October 2026; the enrolment flow below stays later work).
    - **Institution name:** one instance setting names the institution hosting the installation (for UNIMORE, "AImageLab, University of Modena and Reggio Emilia"). The app shows it in the header or About box, in emails and on catalog badges; the API serves it to the web app (plaintext instance metadata, spec §4).
    - **"Developed by AImageLab" stays in every installation's footer**, whatever the institution name: the software's credit, not the operator's.
    - **Superadmin catalog:** a "Processors" section of the console where a superadmin adds, edits and withdraws catalog entries: a processor descriptor (uploaded as a file, as today), an optional container image reference by digest, and a short note on who runs it and how to get it.
    - **Projects pick from it:** the wizard's processor step (spec §11 step 6) and the project's Processors page list the catalog with the badge "Offered by {institution}"; an admin adds an entry instead of uploading a descriptor. Uploading a descriptor file stays possible for a project's own processors.
    - **Trust:** a catalog entry is a server-side offer, not a signed claim: the badge says the installation offers it, never that it is verified. Nothing changes for data access: registering a catalog processor is the same signed, per-project registration in the admin's browser with the processor's own keys (bound grants, trust anchor, audit), so a server that forges an entry still gets no data without an admin registering it.
    - **Keys stay out of descriptors:** one descriptor (one program) can be run by several institutions, each with its own keys; each project registers it with the keys of whoever runs it.
    - **AImageLab's processors** (the owner aligns them with the catalog later) are entries of UNIMORE's catalog. An institution runs a processor's image on its own machine, or asks the processor's maker to run it: for AImageLab, a custom request per project on its GPUs (owner, 10 October 2026), never a default, because that processor decrypts the data.
    - Later, optionally: an enrolment flow in which the operator's machine sends its public keys with a one-time code and the admin confirms their fingerprint, instead of pasting public keys.
22. **Italian UI** (moved from Phase 3; owner, 10 October 2026; **last** in the chain, owner 11 October 2026: translations come after every feature, WP-80): an `it` FormatJS catalog of every message, tour text and the landing site, a language switch, and RTL readiness checks.

23. **Dataset and annotation statistics** (owner, 11 October 2026): a project page with the dataset's figures (patients, studies, series, images by site and modality; progress per task) and the annotations' figures, computed live **in the browser** from decrypted data (the server cannot compute them: it never sees answers): inter-annotator agreement (Cohen's kappa for pairs, Fleiss' kappa or Krippendorff's alpha for more annotators, ICC for numbers, Dice and IoU for masks and shapes), and each annotator's statistics (items done, agreement with the others and with consensus, label distribution). Needs item 5.
24. **Interactive processors** (moved from Phase 3; owner, 11 October 2026: AImageLab has a SAM-based click-to-segment algorithm): a member clicks on the image and an interactive processor returns a mask while they work. A session is a job with a signed statement like any other (per-job access to the series it opens), kept open while the member works: clicks go to the processor and masks come back encrypted under the job's keys, and each result is a proposal the member keeps or edits. Needs a persistent connection (WebSocket or long poll) between browser, API and processor, and latency low enough to feel live. **Done in WP-86:** sessions, the WebSocket relay, `ygg-processor serve` and AI assist on labelmap and polygon tasks; the SAM processor's descriptor and README are in `processors/sam-click/`.

**Gate G3:** Phase 2 is feature complete: every Phase 2 WP (WP-79 to WP-107, `README.md`) is done (owner, 11 October 2026; the old definition, "the Yggdrasil 3 projects have been re-uploaded", went with item 17).

## Phase 3 — Ecosystem and 1.0

**Unified into Phase 2** (owner, 11 October 2026): the plugin API and plugin catalog are WP-103 (**built 14 October 2026**: the installation's plugin catalog in the console, plugin API 1.0.0, the template plugin and the guides; `docs/architecture.md` §36). **Dropped** (owner, 11 October 2026): institutional SSO, the DICOMweb and FHIR gateway, and DOIs for snapshots. What stays here: the Helm chart and the 1.0 release, deferred with the other release work until the platform is feature complete.

- ~~Plugin catalog~~ (each installation's own: WP-103) and a community processor catalog (each installation's own catalog is Phase 2 item 21; running AImageLab's processors on its GPUs is a custom request per project).
- Helm chart for Kubernetes.
- 1.0 release.

## Still open in the spec (§18)

- Who performs the external cryptography review, and when.
- (Decided 10 October 2026: the terms of use are reviewed and in force for UNIMORE's installation; AImageLab runs processors on its GPUs only on a custom request per project; one institution per installation.)
