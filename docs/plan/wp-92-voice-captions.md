# WP-92 · Voice captions

- **Status:** todo
- **Phase:** 2 (item 1, [later-phases.md](later-phases.md))
- **Depends on:** WP-84
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 1 and the owner's decisions there first)

## Goal

Readers record push-to-talk voice captions as annotations, transcribed by a processor.

## Scope

- Push-to-talk Opus recording in the browser, encrypted as an annotation asset; playback.
- A Whisper transcription processor example (per-job), writing the transcript as a proposal the reader edits.
- Export audio and transcripts.

## Out of scope

Live dictation.

## Acceptance

- E2E: record a caption (fake media stream), play it back, run the transcription example, accept the text.
- Guides for new or changed pages; FormatJS messages (en and it); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
