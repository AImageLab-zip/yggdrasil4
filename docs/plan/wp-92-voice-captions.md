# WP-92 · Voice captions: live speech-to-text

- **Status:** done-with-followups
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

**Status: done-with-followups** (13 October 2026, one session). Readers dictate free-text answers live through a `transcribe` interactive session; the transcript is the answer; a task may also keep the recordings. `docs/architecture.md` §29 is the design record (deviation 15); contracts **1.18.0**.

### What exists now

- **Contracts 1.18.0** (additive; changelog in `specs/README.md`): `processor/descriptor-v1` `interaction.mode` `transcribe` with required `retainsAudio` (const false), no `prompts`; `processor/api-v1.md` §6.1 and §6.3 (`transcribe` sessions have no inputs or grants; messages `audio`, `end`, `partial`, `final`, `error`); `lease-v1` `objects` may be empty in a session only; `ygg.value.text@1` config `voice` (`transcript` | `transcript-and-audio`) and body `recordings` (`asset`, `mediaType` `audio/wav`, `size`, `duration`); `export/native-v1.md` (`.wav` attachments, `text.recordings` column). Fixtures listed in the changelog.
- **API:** `processors/inputs.py` `transcribes()`; `collect` returns no inputs for a transcription processor; `processors/api.py` does not cancel a transcription session for having no objects at claim; `projects/manifests.py` `voice_tasks()` and the audit action `manifest.voice-audio` (`audit.py`) when a published manifest changes which tasks keep voices. Test `tests/test_sessions.py::test_transcription_sessions_read_nothing_and_voice_is_audited`. No new operation (no sweep gate), no new route (no a11y route).
- **SDK:** `yggdrasil_processor.session`: `AudioChunk`, `utterance_of`, `partial_message`, `final_message`, `error_message(…, utterance=)`, `transcription_handler(transcribe, partial_every=0.5)`, constants `SAMPLE_RATE`, `MAX_CHUNK_BYTES`, `MAX_UTTERANCE_SECONDS` (exported `AudioChunk`, `transcription_handler`); export: `audio/wav` → `.wav`, text tables gain `text.recordings` (`tables.RECORDINGS_SEEN`). Example/test processor `examples/scripted-captions` (`scripted_captions:handle`, descriptor). Tests `tests/test_session.py` (chunks, handler, a full transcription session against the fake API with no objects), `tests/test_export_formats.py::test_dictated_text_columns`.
- **Processor:** `processors/whisper-captions/descriptor.json` (validated by the API test of published descriptors) and `README.md` (faster-whisper on a GPU, partials, what it must not keep, deployment).
- **Web:** `annotate/pcm.ts` (resampler, PCM, WAV encode/decode; tests), `annotate/capture.worklet.ts` (AudioWorklet, loaded with `?worker&url`), `annotate/microphone.ts` (`Microphone.open/close`, `MicrophoneError`), `annotate/dictation.ts` (`useDictationHost` and `DictationContext`, provided by `pages/Workspace.tsx`; `useDictation(taskId, keepAudio)`), `annotate/DictationPanel.tsx` (in `AnnotateSection`'s `fieldBlock` for free-text tasks; `recordParent` from `TaskPanel.parentFor`), `annotate/recordings.ts` (`storeRecording`, `readRecording`, `RecordingPlayer`), `annotate/references.ts` `storeBytes` (shared with attachments); `annotate/assist.ts` exports `useVerifiedProcessors` and `interactiveByTask(…, mode)`; `processors/inputs.ts` grants nothing for `transcribe`; `annotate/regions.ts` `holdsFiles` replaces the `!type.assets` test (regions, guides, clinical form field types); RegisterDialog notice `register-voice`; catalog trigger "interactive (dictation)"; plugin `annotation-values`: text input keeps `recordings`, `assets()` lists them, config editor's **Dictation** radio with the warning (`text-voice`, `text-voice-warning`). Anchors: `dictation`, `dictation-toggle`, `dictation-talk` (`data-talking`), `dictation-stop`, `dictation-voice` (`data-kept`), `dictation-status` (`data-status`), `dictation-partial`, `dictation-seconds`, `dictation-error`, `dictation-proposal`, `dictation-keep`, `dictation-discard`, `dictation-keep-error`, `dictation-recordings`, `dictation-recording` (`data-playing`), `dictation-play`. Guide step `dictation` (`guide.task.dictation`) for free-text tasks bound to an interactive entry.
- **Headers:** `Permissions-Policy` `microphone=(self)` in `deploy/caddy/Caddyfile` and `apps/web/scripts/devHeaders.ts`; `e2e-prod/headers.spec.ts` checks it; install guide updated.
- **E2E** `apps/web/e2e/captions.spec.ts` (the acceptance; Chromium's fake microphone, `scripted_captions` served by `ygg-processor serve`).
- **Docs:** architecture §12 (`transcribe` mode), §15 deviation 15, §29; threat model limit 27 and §14; spec §6 (Voice row) and §10; later-phases item 1; landing `annotate.md` (Dictation), `export.mdx`, `processor-sdk.mdx`; SDK README.

### Verification

- `make check`: green (pytest 1804 passed, 8 skipped; web Vitest 581 passed, 1 skipped; every package's tests, lint, typecheck). `make gen`: no drift after the catalog update.
- `e2e/captions.spec.ts` alone: passed. Transcript-only task: the panel says the voice is not kept; holding the talk button, the partial text "Hypodense lesion…" arrives while the button is still held; the final text kept, the field holds it, "All changes saved.", the server's body is `{text}` only, and the database holds no derived asset of the project. Transcript-and-audio task: opening its session ends the other one; the kept dictation lists "Recording 1 (… s)", the body lists one `audio/wav` recording whose decrypted asset is a RIFF WAV of the stated size and the only derived asset; after a reload the text and the recording are back and the recording plays (`data-playing`); axe clean; both session jobs `succeeded`, no `job.grant` in the audit, `manifest.voice-audio` present; the export's `finding` table has the text and no `text.recordings`, the `report` table lists the recording's path, and the archive holds the `.wav` (RIFF) and its metadata document only; no page errors.
- `CI=1 make e2e`: 180 passed, 3 skipped (opt-in), 1 flaky (`formats.spec.ts` NIfTI pairs, the known load flake, passed on retry), `captions.spec.ts` included.

### Decisions (taken without the owner, as the session's standing guidance asks)

- **Dictation is a feature of the free-text type, not a new type** (deviation 15): `ygg.value.text@1` gains `voice` and `recordings`, so review, consensus, conditions, exports and the panel work unchanged.
- **Audio is 16 kHz 16-bit PCM, stored as WAV**, not Opus: no encoder in the browser, none needed by Whisper, playback through Web Audio without a Blob, 32 kB/s.
- **A transcription session reads nothing**: no inputs, no grants (the processor hears the voice only); its target is the open series, for the site and the audit; the descriptor's modalities say where it is offered.
- **The descriptor declares `retainsAudio: false`** (schema const); the platform cannot check it (threat model limit 27).
- **Keeping appends** the final text to the answer (space, or a new line on multiline tasks); the proposal itself is not editable (an editable proposal would be unsaved text); the reader edits the answer, which autosaves.
- **One dictation at a time** in the workspace; the microphone is open only while the button is held; push-to-talk ends on the pointer's or key's release anywhere, or on window blur.
- **Audited** by `manifest.voice-audio` when a published manifest changes which tasks keep voices; recordings are `asset.upload`s.
- **Recordings are exported wherever they exist** (only tasks that kept voices have them, including ones made before the setting was turned off); turning it off deletes nothing.
- **`microphone=(self)`** in the production and dev `Permissions-Policy`.

### Follow-ups

- Deleting a recording: a derived asset cannot be deleted while a revision of a live annotation names it; an admin today deletes the annotation. A "remove recording" (new revision) plus purging unreferenced recordings belongs with the orphan derived-asset purge (later-phases, Storage).
- Dictation in clinical forms and region-level tasks; a level meter and a waveform while speaking; keyboard shortcut to talk from anywhere in the panel.
- The Whisper processor itself (owner, on a GPU machine; `processors/whisper-captions/README.md`).
- Opus (WebCodecs) if bandwidth ever matters; an `initial_prompt`/vocabulary parameter for medical terms.
- Italian texts of the new messages (WP-80).

### Gotchas

- `postMessage(chunk, [chunk.buffer])` detaches `chunk`: count its length before transferring (the worklet once looped forever and froze the page when audio graph calls blocked on it).
- `usePress` ends a press when the pointer leaves the button: the talk button attaches its own window listeners on press start instead.
- Derived assets are not listed by any route; the E2E reads the database to prove a transcript-only task stored none.
- Never `pkill -f vite`: it also stops the owner's play instance (`~/Lab/Yggdrasil4-play`, :5173). Kill test servers by PID.
