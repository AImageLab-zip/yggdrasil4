"""Scripted captions: the transcription test processor (WP-92).

It stands in for a real speech-to-text model (``processors/whisper-captions/``) in the end-to-end
tests, on the CPU, with the standard library only: whatever the member says, the text it hears is
a fixed script, revealed one word for every half second of audio while they speak, and whole
once they release push-to-talk. It keeps no audio: the SDK's handler drops each utterance's
samples once its final text is sent.

    ygg-processor serve scripted_captions:handle --descriptor descriptor.json …
"""

from __future__ import annotations

import math
import os

from yggdrasil_processor import Session, transcription_handler
from yggdrasil_processor.session import SAMPLE_RATE

SCRIPT = os.environ.get(
    "YGG_SCRIPTED_CAPTION",
    "Hypodense lesion in segment four, about two centimetres.",
)
WORD_SECONDS = 0.5


def transcribe(session: Session, pcm: bytes, final: bool) -> str:
    words = SCRIPT.split()
    if final:
        return SCRIPT
    heard = len(pcm) / 2 / SAMPLE_RATE
    return " ".join(words[: min(len(words), max(1, math.floor(heard / WORD_SECONDS)))])


handle = transcription_handler(transcribe, partial_every=WORD_SECONDS)
