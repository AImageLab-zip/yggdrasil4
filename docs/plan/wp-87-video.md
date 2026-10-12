# WP-87 · Video: frame-accurate annotation

- **Status:** done-with-followups
- **Phase:** 2 (item 8, [later-phases.md](later-phases.md))
- **Depends on:** WP-83
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 8 and the owner's decisions there first)

## Goal

Endoscopy and laparoscopy videos are uploaded, viewed frame-accurately and annotated on the frames the task chooses.

## Scope

- Ingest MP4 and WebM, de-identify container metadata, encrypt in chunks with range reads. AVI is refused with a message to convert it first (owner, 12 October 2026, below).
- Player with WebCodecs: frame-accurate seek, step, playback rate; the task's annotation frame rate (for example 1 frame per second) defines which frames are annotated, and the player steps between them.
- Temporal annotations: intervals and frame tags; per-frame shapes and masks with overlapping typed region layers.
- Export: video originals and per-frame annotations (native layout, tables, masks as image sequences).

## Out of scope

NPZ export (dropped); SAM video prompts; AVI (refused at ingest, not transcoded).

## Owner's decisions (12 October 2026, second session)

1. **Per-frame masks now:** labelmaps on video frames, exported as image sequences. This changes the rule "one labelmap annotation per reader, task and target, enforced by the server": a video's mask task holds one mask per annotated frame, designed with the labelmap autosave, consensus (WP-81) and export (architecture §24).
2. **AVI is not supported:** no in-browser transcoding (the platform converts no other format at ingest, and `prepare` must stay deterministic). Ingest refuses `.avi` with a clear, translatable message to convert to MP4 or WebM first.

## Acceptance

- E2E: upload a short video, annotate at 1 FPS with shapes and an interval, reload, export.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**Status: done-with-followups** (second session, 12 October 2026). The first session built upload, de-identification, the frame-accurate player, the annotation frame rate, shapes on frames, intervals and frame tags, reload and export; the second session built the two items it left, as the owner decided (above): **per-frame masks** with their export as image sequences, and **AVI refused at ingest**. It also fixed the WP-86 race in `test_sessions.py::test_how_sessions_end`.

### Second session: masks of video frames, AVI

**What exists now** (architecture §24, "Per-frame masks" and "AVI is refused at ingest"; contracts 1.12.0)

- **Contracts 1.12.0** (additive): envelope `frame` (integer ≥ 0); `ygg.video@1` lists `ygg.segmentation.labelmap@1`; `volume-v1.md` §6 (a video's pixel grid is `video.width` × `video.height`); `native-v1.md` §5 (`frame` in annotation documents), §2 (entries) and new **§9** (PNG image sequences); fixtures `envelope-v1/valid/video-frame-mask.json`, `invalid/frame-negative.json`; changelog in `specs/README.md`.
- **Server:** column `annotations.frame` (spec §4), migration `0033_video_frame_masks.py` (the three reader/consensus unique indexes include `frame`, `NULLS NOT DISTINCT`). `tasks.framed(document, task)` (labelmap, asset level, entry plugin with the `media-time` space, from the built-in descriptors), `service.check_frame` (`frame-required`, `frame-unexpected`), `check_reader_free` and `check_consensus_inputs` per frame; `AnnotationIn.frame`, `AnnotationOut.frame`, the processor/export `Envelope.frame`; a retried create must name the same frame (`id-taken`). Manifest rule `video-mask-level` (rule 3, `_plugin_ids`): a labelmap task on a video entry must be asset-level. Tests `apps/api/tests/test_video_masks.py`.
- **SDK export:** `export/labelmaps.py` `png()` (greyscale 8/16-bit PNG writer, zlib only, deterministic) and `frame_png()`; the worker notes each frame mask's `frame` (checked against the selector) and `reader`, takes the video's pixel grid from its metadata (`_Plan.pixel_grids`), writes `frames/{task}/{target}/{reader}/{frame:06d}.png` and `.json` in every export (role `labelmap`), and annotation documents carry `frame`. Tests `test_video_frames_masks_are_image_sequences`, `test_frame_png_refuses_masks_off_the_frame` in `sdk/python-processor/tests/test_export_formats.py`.
- **Web:** `SlotInfo.frame`, `frameKey`, `LocalDraft.frame`, `LabelmapDraftHeader.frame` (`annotate/session.ts`, `labelmapDraft.ts`); `labelmapSelector(task, frame)`, `framedTask`, `LabelmapTask.framed`, `LabelmapStore.keptFrames()`/`keeps()`, the hook's `media` option (the brush paints the armed task's annotated frame on screen; frames' masks are read only near the frame on screen, or when they hold strokes or a kept draft) in `annotate/labelmaps.ts`; `annotatedFrame` in `annotate/player.ts`; `Section.frames`, `keyOf` (frame key, `…#none` off an annotated frame), `frameSlotsOf`, `FrameRef` in `annotate/tasks.ts`; the panel's frame slots (server rows' `frame`, answer and mask drafts) in `TaskPanel.tsx`; frame tasks as several slots in `AnnotateSection.tsx` (submit, required, save state, region parents "Tissue, frame 3"); `LabelmapTaskField` (`frame`, `frames`: "Mask of frame N", "Masks go on annotated frames only…", a button per masked frame that seeks there, anchors `labelmap-frames`, `labelmap-frame`, `labelmap-frame-seek`); `isMine`/`fetchMine` and `opinionsOf`/`consensusOf`/`recordConsensus` by frame; a consensus card per frame (`ConsensusCard` `frame`, anchor `consensus-frame`); mask statistics per frame; `openAnnotations` refuses a row whose `frame` is not its selector's (`frame-mismatch`); `assetPixelGeometry` reads `video` metadata; the wizard moves video masks to the asset level (`videoMaskLevel`); guide step `labelmap-frames` (`guide.task.frameMasks`) and the frame rate text now says masks too.
- **AVI:** `IngestHost.route` returns `avi` for a RIFF `AVI ` file or a `.avi` name where the project takes MP4/WebM (`isAvi` in `upload/ingest.ts`), reject code `avi` (`@yggdrasil/ingest` `RejectCode`), message `upload.rejectedAvi`. Elsewhere an AVI stays "not of a format this project accepts".
- **Sessions race (WP-86):** `processors/sessions.py` `_end(…, tell=…)` relays the end reason to the other side before committing `session_ended_at`, so that side's next check cannot see the end first and report it as `ended` without the reason.

**Verification (second session)**

- `make check`: green (lint, typecheck, every Vitest suite: web 575 passed, 1 skipped; pytest 1718 passed, 8 skipped).
- New tests: `apps/api/tests/test_video_masks.py` (frame required and refused, one per reader and frame, retries, lists, consensus per frame, the asset-level manifest rule); SDK tests above; web `labelmaps.test.ts` ("masks of video frames": two frames' strokes kept on the device, restored by a new store and uploaded with their frames and selectors), `tasks.test.ts`, `session.test.ts`, `player.test.ts`, `upload/avi.test.ts`. `test_sessions.py` passed three runs in a row.
- `e2e/video.spec.ts` (acceptance, extended): an AVI beside the MP4 is refused with its message; liver masks painted on frames 21 and 11 (1-based), each drawn on its own frame only, none between annotated frames, the frame buttons seek, two server annotations with `frame` 10 and 20 matching their selectors, axe; after a reload the masks come back on their frames; submitted; the export holds `frames/…/000010.png` and `000020.png` (PNG signature, 64 × 48 sidecars). 3 passed.
- `CI=1 make e2e`: 171 passed, 3 skipped (opt-in).

**Deviations and decisions (second session)**

- **The frame is a plaintext column** (`annotations.frame`, spec §4): the server cannot read the selector, and uniqueness per frame needs it. It reveals which frames a reader masked, as `task_id` reveals which tasks they answered. It is not bound into the ciphertext; clients check it against the selector.
- **Video masks are asset-level only** (manifest rule `video-mask-level`): a series-level labelmap is a volume mask; a video series has one asset, whose frames the masks lie on.
- **Frames are absolute** (the zero-based frame index), not indexes among annotated frames, so a change of the task's `frameRate` keeps existing masks where they are; the server does not check that a frame is an annotated one (it cannot read the video's frame times).
- **PNGs are written in every export** (the native layout, beside the NIfTI copies), not as a separate format: no descriptor change, so bundled workers stay registered.
- **AVI is refused, not transcoded** (owner).

**Follow-ups (second session)**

- Processors cannot write masks of video frames: the results API (`specs/processor/api`) carries no `frame`, so such outputs are refused (`frame-required`). Interactive assist stays series-level (volumes).
- No slice interpolation between annotated frames (2D masks have none); a "copy the previous frame's mask" action would help readers.
- The export worker descriptor's version was not bumped for §9 (as for earlier additive layout changes).
- Italian texts of the new messages (WP-80).

### First session

**What exists now** (architecture §24 is the design record; §15 deviation 11)

- **Contracts 1.11.0** (additive): `data/entity-meta-v1` asset `video` (`VideoAssetStructure`: width, height, WebCodecs codec string, frames, duration, frameRate); manifest task `frameRate`; types `ygg.temporal.interval@1` (`intervals`: label, start, end, startTime, endTime) and `ygg.temporal.frame-tag@1` (`tags`: label, frame, time), config `labels`; fixtures; `export/native-v1.md` §3 suffixes and §7 temporal columns; changelog in `specs/README.md`.
- **`@yggdrasil/deid/video`** (`packages/deid/src/video/`): `mp4Track`, `webmTrack`, `videoTrack(format, source)` over a `ByteSource` (memory or ranged reads, read in 4 MiB windows), `deidentifyMp4`, `deidentifyWebm` (also exported from `@yggdrasil/deid`), codec strings (`codec.ts`). Fixtures made with FFmpeg in `packages/deid/tests/video/` (planted title, comment, artist, date, location; an audio track in `audio.*`), tests `tests/video.test.ts`.
- **Ingest:** `@yggdrasil/ingest` formats `mp4` and `webm` (`isMp4`, `isWebm`, `meta.video`, risk flag `video`); random names keep `.mp4`, `.mov`, `.webm`, `.mkv`.
- **Plugin `plugins/modality-video`** (`ygg.video@1`, layout `player` = `StackViewer`), registered in `apps/web/src/plugins.ts`, its descriptor copied into the API image (`deploy/docker/api.Dockerfile`); the E2E stub ingest worker routes `ygg.video` to it.
- **Viewer** (`packages/cornerstone`): `video.ts` (`VideoFrames`, `decoderConfig`, `VideoError`), the loader's video path (`ImageSource.video`, `videoTrackOf`), `stackImages` lists a video's frames, `StackViewer` reads the track first, starts at frame 0, publishes `VideoLayer.onFrame`, follows `VideoLayer.seek`, gives `ShapeView.annotationFrame`, shows `VideoBar` (anchors `video-bar`, `video-play`, `video-previous`, `video-next`, `video-rate`, `video-scrubber`, `video-marks`, `video-time`, `video-rate-note`) and says when the browser cannot decode (`stackViewer.noWebcodecs`, `stackViewer.codec`). `ShapeOverlay`: series-level pixel shapes on a single video carry the frame; `notAnnotated` refusal.
- **viewer-shell:** `VideoLayer`/`VideoLayerContext`/`useVideoLayer`, `VideoPosition`, `annotationFrames`, `timecode` (from plugin-api); `DrawingTool.frameRate`.
- **plugin-api:** `ViewerAsset.size` (plaintext bytes), `AnnotationServices.media` (`MediaServices`, `MediaPosition`, `useMediaPosition`), `timecode`.
- **Plugin `plugins/annotation-temporal`**: `temporalInterval`, `temporalFrameTag` (inputs in `inputs.tsx`: label picker, "Start an interval here", per-interval show start/end, start/end here, remove; "Tag this frame"), config editor = geometry's `LabelsConfigEditor`; tests `tests/temporal.test.tsx`.
- **Web:** `annotate/player.ts` (`PlayerPosition` store outside React state, `annotationFrameRate`), Workspace provides `VideoLayerContext` and `media` to the task panel; `annotate/shapes.ts` passes the task's `frameRate` to the tool; wizard: an "Annotation frame rate" field on series- and asset-level tasks bound to a video entry (`data-guide="task-frame-rate"`), temporal types start with one label; upload review text for the `video` flag; guides: `video-bar` step, `guide.task.interval`, `guide.task.frameTag`, `guide.task.frameRate`.
- **SDK export:** `tables` columns for temporal types (`intervals.count`/`intervals`, `tags.count`/`tags` with label names), `.mp4`/`.webm` input suffixes; test `test_temporal_types_columns`.
- **E2E** `apps/web/e2e/video.spec.ts` (2 tests) and `FreshProject.assetsOf`.

**Verification**

- `make check`: green (lint, typecheck, every Vitest suite: web 570 passed, 1 skipped; pytest 1712 passed, 8 skipped). An earlier run hit `test_sessions.py::test_how_sessions_end` once (a WP-86 race: the processor may see `session_ended_at` before the relayed `signed-out`); it passes on rerun.
- New unit tests: `packages/deid/tests/video.test.ts` (H.264 with B-frames, moov first and last, VP9, audio tracks; planted metadata gone, samples byte-identical; the outputs decode in FFmpeg), `packages/viewer-shell/tests/video.test.ts`, `plugins/annotation-temporal/tests/temporal.test.tsx` (axe), `plugins/modality-video/tests/plugin.test.ts`, guide tests, SDK `test_temporal_types_columns`.
- `e2e/video.spec.ts` (the acceptance): upload through the real ingest, frame-accurate stepping (pixel values per frame, back past key frames), play and pause, a box refused off an annotated frame and drawn at 1 FPS, an interval, server payloads, reload, axe, no plaintext Blob or URL under a production CSP; export through the bundled worker with the de-identified video and the tables. Repeated twice with 4 workers alongside `measurements.spec.ts`: 11 passed.
- `CI=1 make e2e`: 171 passed, 3 skipped (opt-in).

**Deviations and decisions**

- **No `<video>` element** (spec §5 says "HTML video + WebCodecs"): it plays only from a URL, which plaintext may never become; frames are decoded with WebCodecs and shown by the stack viewer, so shapes, measurements and keys work unchanged (architecture §15, deviation 11).
- **De-identification rewrites nothing that moves:** removed boxes and elements become `free`/Void of the same size, and other tracks (audio included) are removed with their samples zeroed. Fragmented MP4 is refused for now.
- **Temporal annotations are one per reader and target**, holding all their intervals or tags (as relations, WP-84), rather than a new selector space: the slot rule, autosave and conflicts stay as they are. The `media-time` selector space in the descriptor schema stays unused.
- **Times are stored with frames** in the bodies (the reader's player read them), so tables need no video parsing in the export worker.
- **The annotation frame rate is per task** (owner, item 8); the player follows the armed tool's task, else the series' first task with a rate; shapes are refused on other frames, temporal marks are not restricted.

**Follow-ups**

- Fragmented MP4 (MediaRecorder and some recorders' output) and HEVC on browsers without a platform decoder (refused cleanly today).
- A timeline in the player drawing the intervals and tags; keyboard marks (in and out) for intervals.
- A shape in progress is not tied to its frame until finished (a polygon begun on one frame and closed on another lands on the last).
- The wizard preview has no sample video (WP-73's samples are volume and picture only).
- Videos over 2 GiB are refused by ingest (held whole in memory for de-identification).
- Italian texts of the new messages (WP-80).

**Gotchas**

- Escape once puts a shape tool down; a selected shape still takes the arrow keys (nudge) until a second Escape deselects it, and only then do ← and → step annotated frames.
- The decoder is told the frame number as the chunk timestamp, so outputs name their frame; `VideoFrames` serializes requests, so a seek backwards waits for the frame in progress.
- `make e2e`'s web server uses the stub ingest worker (`apps/web/src/upload/stub/worker.ts`): a new modality plugin must be routed there too, or its files are "not of a format this project accepts".
