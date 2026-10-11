# WP-92 · Voice captions: live speech-to-text

- **Status:** todo
- **Phase:** 2 (item 1, [later-phases.md](later-phases.md))
- **Depends on:** WP-84, WP-86
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 1 and the owner's decisions there first)

## Goal

Readers dictate captions: they speak, and the text streams back in real time from an interactive transcription processor as a proposal they edit. Keeping the audio itself is an optional extra the task enables.

## Owner's decisions (11 October 2026)

- **Live, not batch.** Transcription is real time, through the interactive-processor session of WP-86 (the same WebSocket relay as SAM click-to-segment), not a job run after recording.
- **Transcript only by default.** The audio is streamed to the processor and never stored, in the browser or on the server. The transcript is the annotation.
- **Audio retention is an option of the task, in the manifest** (wizard and manifest edits): "transcript only" (default) or "transcript and audio". Readers' voices are a new kind of personal data, so enabling it shows a warning, is recorded in the manifest and audited. A task may keep both.

## Scope

- **Session:** a caption session is an interactive job (WP-86): signed statement (YGG1 1.3 §6.3), grants as narrow as a per-job job's, ending on lock, sign-out or idle. Reuse WP-86's session, relay and `ygg-processor serve`; do not build a second channel.
- **Streaming:** push-to-talk in the browser captures Opus chunks, encrypts each under the job's keys and sends them over the session; the processor returns partial and final text, encrypted the same way. The server relays ciphertext only. Partial text appears live in the task panel; the final text is a proposal the reader keeps, edits or discards, and it autosaves (device draft, then server) like every answer.
- **Audio option:** the manifest's task setting (`transcript` | `transcript-and-audio`, contracts and `make gen`). With audio on, the recording is also kept as an encrypted annotation asset with playback. The tool tells the reader, before recording, whether their voice is kept. A manifest edit changes only new captions; turning audio off does not delete existing recordings (an admin deletes them explicitly).
- **Processor trust:** even without retention the processor hears the voice. The descriptor declares that it retains no audio; the access confirmation names voice audio as what it receives; the threat model covers both.
- **Processor:** the Whisper streaming transcription processor's descriptor in `processors/whisper-captions/` with a README for its future implementation on a GPU machine with the SDK's interactive mode.
- **Processing algorithms are not implemented here** (owner, 11 October 2026): the WP adds the platform support, the processor's descriptor (manifest entry) in `processors/`, and documentation for a future session that implements and activates it on a GPU machine. Tests use a trivial CPU test processor (audio chunks in, scripted text out), not the real algorithm.
- **Export:** transcripts always; audio only for tasks that keep it.

## Out of scope

Server-side or batch transcription of stored audio; speaker diarization.

## Acceptance

- E2E with the test processor and a fake media stream: push to talk, partial text arrives while speaking, accept the final text, autosave; a transcript-only task stores no audio object; a transcript-and-audio task plays the recording back and exports it.
- SDK tests for the streaming mode; contracts vectors for the new manifest setting.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
