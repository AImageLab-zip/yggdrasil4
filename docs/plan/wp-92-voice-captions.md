# WP-92 · Voice captions

- **Status:** todo
- **Phase:** 2 (item 1, [later-phases.md](later-phases.md))
- **Depends on:** WP-84
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 1 and the owner's decisions there first)

## Goal

Readers record push-to-talk voice captions as annotations, transcribed by a processor.

## Scope

- Push-to-talk Opus recording in the browser, encrypted as an annotation asset; playback.
- Transcripts: a text output that a processor writes as a proposal the reader edits; the Whisper transcription processor's descriptor in `processors/whisper-captions/` with a README for its future implementation.
- **Processing algorithms are not implemented here** (owner, 11 October 2026): the WP adds the platform support, the processor's descriptor (manifest entry) in `processors/`, and documentation for a future session that implements and activates it on a GPU machine. Tests use a trivial CPU test processor, not the real algorithm.
- Export audio and transcripts.

## Out of scope

Live dictation.

## Acceptance

- E2E: record a caption (fake media stream), play it back, run the test processor, accept the text.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
