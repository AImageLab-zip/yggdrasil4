# WP-87 · Video: frame-accurate annotation

- **Status:** todo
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

(to fill in)
