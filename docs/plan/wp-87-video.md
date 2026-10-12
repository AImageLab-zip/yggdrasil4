# WP-87 · Video: frame-accurate annotation

- **Status:** partial
- **Phase:** 2 (item 8, [later-phases.md](later-phases.md))
- **Depends on:** WP-83
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 8 and the owner's decisions there first)

## Goal

Endoscopy and laparoscopy videos are uploaded, viewed frame-accurately and annotated on the frames the task chooses.

## Scope

- Ingest MP4, WebM and AVI (transcode AVI in the browser if needed), de-identify container metadata, encrypt in chunks with range reads.
- Player with WebCodecs: frame-accurate seek, step, playback rate; the task's annotation frame rate (for example 1 frame per second) defines which frames are annotated, and the player steps between them.
- Temporal annotations: intervals and frame tags; per-frame shapes and masks with overlapping typed region layers.
- Export: video originals and per-frame annotations (native layout, tables, masks as image sequences).

## Out of scope

NPZ export (dropped); SAM video prompts.

## Acceptance

- E2E: upload a short video, annotate at 1 FPS with shapes and an interval, reload, export.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**Status: partial.** Upload, de-identification, the frame-accurate player, the annotation frame rate, shapes on frames, intervals and frame tags, reload and export are done and pass the acceptance E2E. **Remaining** (a next session, same WP number):

1. **Per-frame masks**: labelmap tasks on video frames (a 2D mask per annotated frame on the frame's pixel grid; today 2D masks are one per asset, frame 0, and the labelmap store keys one working copy per slot), listed in the video descriptor's `annotationTypes` only then, with device drafts, uploads and conflicts as for 2D masks, and **their export as image sequences** (one PNG per frame under the native layout; the export worker is standard library only, so a PNG writer of its own or masks as NIfTI slabs).
2. **AVI at ingest**: a decision is needed first (owner). A transcode in the browser (ImageDecoder for MJPEG frames, VideoEncoder, a WebM writer) would make `IngestPipeline.prepare` non-deterministic across runs, which resumed uploads rely on (WP-71 matches re-uploads by the hash of prepared bytes); the alternative is refusing AVI with a message to convert it first.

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
