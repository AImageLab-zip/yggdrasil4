# Whisper captions (interactive transcription processor)

AImageLab's live dictation with Whisper as an **interactive processor** of Yggdrasil 4 (WP-92):
a reader opens **Dictate** on a free-text task, holds the talk button while speaking, sees the
text arrive while they speak, and on release gets the final text as a proposal they keep, edit
or discard.

This directory holds the processor's **descriptor** (`descriptor.json`), which an installation
offers in its processor catalog and projects add to their manifest, and this README for the
session that implements it. **The model itself is not implemented here** (owner, 11 October
2026): it runs on a GPU machine with the SDK's interactive mode, implemented and activated later.

## What it receives, and what it must not keep

- **The reader's voice, and nothing of the project.** A `transcribe` session's job has no inputs
  and no key grants (`specs/processor/api-v1.md` §6.3): the processor never sees images,
  metadata or annotations. The series named as the session's target only says where the reader
  works.
- **It keeps no audio.** The descriptor declares it (`interaction.retainsAudio`, which the
  schema allows only as `false`), the register dialog and the dictation panel tell admins and
  readers so, and the threat model lists it: the platform cannot check it, so the operator must
  make it true. No files, no logs of audio or text, no training sets. Keeping recordings is the
  task's setting (`ygg.value.text@1` `voice`): when a task keeps them, the reader's browser
  stores them encrypted with the answer; the processor is never involved.
- Treat the transcripts as patient data too: never log them.

## What the platform gives it

- **Sessions** (`specs/processor/api-v1.md` §6): each session is a job the SDK
  (`ygg-processor serve module:handle`) claims, whose member's signed statement it verifies,
  then it connects to the session's WebSocket and calls the handler once per member message,
  sealing what it returns (YGG1 1.5 §4.4). The server relays ciphertext only.
- **Messages** (`transcribe` mode): `audio` (16-bit signed little-endian PCM, mono, 16 kHz, about a
  quarter of a second each, numbered by `utterance` and `chunk`), then `end` when the reader
  releases the button. The processor answers `partial` (the whole text heard so far of the
  utterance, replacing the previous one) as often as it likes, and one `final` after `end`.
  An utterance lasts at most five minutes.
- **The handler** is `transcription_handler(transcribe)` from `yggdrasil_processor`: it gathers
  each utterance's samples in memory (dropped once the final text is sent, and with the
  session), calls `transcribe(session, pcm, final=False)` after every `partial_every` seconds of
  new audio and `transcribe(session, pcm, final=True)` on `end`. `pcm` holds every sample of the
  utterance so far.

## Implementing it

Follow `sdk/python-processor/examples/scripted-captions/scripted_captions.py`, the CPU test
processor with the same interface:

1. **Load the model once per process** (a global), not per session: `faster-whisper` (CTranslate2)
   with `large-v3` or `large-v3-turbo` on CUDA in float16 transcribes a few seconds of audio in
   well under a second. `--jobs N` serves N readers at once in one process.
2. **Convert the samples**: `numpy.frombuffer(pcm, "<i2").astype("float32") / 32768`, already at
   Whisper's 16 kHz, mono.
3. **Partials**: re-transcribe the utterance so far every second or so (`partial_every=1.0`), with
   `beam_size=1`, `vad_filter=True` and `condition_on_previous_text=False`; for long utterances,
   keep the text of settled segments and re-run only the last 20–30 s.
4. **Final**: transcribe the whole utterance with `beam_size=5`; return the joined segments'
   text, stripped.
5. **Language**: the `language` parameter (`session.job.parameters`, default `auto`); pass it to
   the model unless `auto`. Medical vocabulary improves with an `initial_prompt` listing terms the
   project uses, a later parameter if wanted.
6. Never write the samples or the text anywhere; let exceptions fail one message (the SDK
   answers `error`) rather than the session.

## Running it on a GPU machine

1. Build an image from `sdk/python-processor/docker/Dockerfile` with `faster-whisper`, the CUDA
   runtime and the model's weights inside the image; its command is
   `ygg-processor serve whisper_captions:handle --descriptor /app/descriptor.json`.
2. `ygg-processor keygen` on the machine (the keys stay there); give the public keys to the
   project's admin, who registers the processor from this descriptor (entry trigger
   `interactive`, output `caption` bound to the project's free-text tasks) and hands back the
   registration ID, the token and the project's root.
3. Run the container with `--gpus all`, `YGG_PROCESSOR_URL`, `YGG_PROCESSOR_ID`,
   `YGG_PROCESSOR_TOKEN`, `YGG_PROCESSOR_ROOT`, the keys mounted read-only and a volume at
   `/state` for the trust file. It must reach the API over HTTPS and WebSockets (`wss://`).
4. In the workspace, open a series of the project, turn on **Dictate** on a bound free-text task
   and hold the talk button: the browser asks once for the microphone.

The installation's superadmin can then offer the descriptor in the console's **Processors**
section with the image pinned by digest and a note saying who runs it.
