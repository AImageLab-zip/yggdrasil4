"""Interactive sessions (WP-86, ``specs/processor/api-v1.md`` §6): ``ygg-processor serve``.

An interactive processor answers a member while they work. Each session is a job: the runner
claims it, verifies its statement and opens its inputs as for any job, then connects to the
session's WebSocket and calls the processor's **handler** once per message the member sends,
sending back what it returns. Messages both ways are sealed under the job's session key (YGG1
1.5 §4.4), which only the project's members and this processor hold; the server relays them.

A handler takes the :class:`Session` (the opened :class:`~yggdrasil_processor.Job`, and a
``state`` dict kept for the session's length) and one :class:`Message`, and returns the replies:
a message, a list of them, or None. It runs in a worker thread (or on the event loop when it is
a coroutine function), one message at a time, in order::

    def handle(session: Session, message: Message) -> Message | None:
        if message.type != "prompt":
            return None
        prompt = Prompt.of(message)
        ...
        return mask_message(prompt, mask, width, height)

    ygg-processor serve module:handle --descriptor descriptor.json …

The ``segment`` mode's messages (``prompt``, ``mask``, ``error``) have helpers here:
:class:`Prompt`, :func:`mask_message`, :func:`encode_mask` and :func:`decode_mask`.

The ``transcribe`` mode (WP-92: live dictation) has :class:`AudioChunk`, :func:`partial_message`,
:func:`final_message` and, for most processors, :func:`transcription_handler`, which gathers each
utterance's audio and calls a function with it: often enough for partial text while the member
speaks, and once more for the final text when they release push-to-talk::

    def transcribe(session: Session, pcm: bytes, final: bool) -> str:
        return model.transcribe(pcm16_to_float(pcm), ...)

    handle = transcription_handler(transcribe)
    ygg-processor serve module:handle …

A transcription session reads nothing of the project and receives the member's voice: keep none
of it (the descriptor's ``interaction.retainsAudio`` says so, and members are told).
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from .job import Job

__all__ = [
    "MAX_CHUNK_BYTES",
    "MAX_MESSAGE_BYTES",
    "MAX_UTTERANCE_SECONDS",
    "SAMPLE_RATE",
    "AudioChunk",
    "Message",
    "Prompt",
    "PromptPoint",
    "Session",
    "SessionHandler",
    "SessionSocket",
    "decode_mask",
    "encode_mask",
    "error_message",
    "final_message",
    "mask_message",
    "partial_message",
    "transcription_handler",
]

MAX_MESSAGE_BYTES = 1 << 20
"""The largest sealed message the server relays (`api-v1.md` §6.2)."""
_HEADER_LENGTH = 4


class MessageError(ValueError):
    """A message that does not follow the framing of `api-v1.md` §6.3."""


@dataclass(frozen=True)
class Message:
    """One message of a session: a JSON header with a ``type``, and a body of bytes."""

    header: dict[str, Any]
    body: bytes = b""

    @property
    def type(self) -> str:
        return str(self.header.get("type", ""))

    @classmethod
    def of(cls, type_: str, body: bytes = b"", **fields: Any) -> Message:
        return cls({"type": type_, **fields}, body)

    def encode(self) -> bytes:
        """``u32be(len(header)) ‖ header ‖ body``, the header as UTF-8 JSON."""
        header = json.dumps(self.header, separators=(",", ":")).encode()
        return len(header).to_bytes(_HEADER_LENGTH, "big") + header + bytes(self.body)

    @classmethod
    def decode(cls, data: bytes) -> Message:
        if len(data) < _HEADER_LENGTH:
            raise MessageError("a message holds at least its header's length")
        length = int.from_bytes(data[:_HEADER_LENGTH], "big")
        if _HEADER_LENGTH + length > len(data):
            raise MessageError("the header is longer than the message")
        try:
            header = json.loads(data[_HEADER_LENGTH : _HEADER_LENGTH + length])
        except ValueError:
            raise MessageError("the header is not JSON") from None
        if not isinstance(header, dict) or not isinstance(header.get("type"), str):
            raise MessageError("the header is an object with a string type")
        return cls(header, bytes(data[_HEADER_LENGTH + length :]))


@dataclass
class Session:
    """What a handler sees of its session: the job, its inputs opened, and room for state."""

    job: Job
    state: dict[str, Any] = field(default_factory=dict)
    """Kept for the session's length: a model's image embedding, say."""


SessionHandler = Callable[[Session, Message], Any]
"""A processor's handler: its replies to one message, a :class:`Message`, an iterable of them or
None; a plain function runs in a worker thread, a coroutine function on the event loop."""


class SessionSocket(Protocol):
    """The session's WebSocket as the runner uses it (``websockets``' client connection)."""

    async def send(self, message: bytes) -> None: ...

    async def recv(self) -> bytes | str: ...


# --- The `segment` mode ------------------------------------------------------------------------


@dataclass(frozen=True)
class PromptPoint:
    x: int
    y: int
    positive: bool = True
    """False: a point outside the object (the descriptor's ``negative-point``)."""


@dataclass(frozen=True)
class Prompt:
    """A ``prompt`` of the ``segment`` mode: points (and a box) on one slice of the series.

    Positions are indices of the series' canonical geometry (``specs/geometry/volume-v1.md``): the
    slice is index ``slice`` along index axis ``axis`` (0, 1 or 2); ``x`` and ``y`` are the
    indices along the other two axes in increasing order (axis 2: x = i, y = j)."""

    id: int
    axis: int
    slice: int
    points: tuple[PromptPoint, ...]
    box: tuple[tuple[int, int], tuple[int, int]] | None = None

    @property
    def plane_axes(self) -> tuple[int, int]:
        """The index axes of ``x`` and ``y``."""
        first, second = (a for a in (0, 1, 2) if a != self.axis)
        return first, second

    @classmethod
    def of(cls, message: Message) -> Prompt:
        header = message.header
        if message.type != "prompt":
            raise MessageError(f"a {message.type} message is not a prompt")

        def integer(value: Any, what: str, low: int = 0, high: int | None = None) -> int:
            if not isinstance(value, int) or isinstance(value, bool) or value < low:
                raise MessageError(f"{what} is an integer from {low}")
            if high is not None and value > high:
                raise MessageError(f"{what} is at most {high}")
            return value

        points = header.get("points")
        if not isinstance(points, list) or len(points) > 1000:
            raise MessageError("points is a list of at most 1000")
        parsed = []
        for point in points:
            if not isinstance(point, dict):
                raise MessageError("a point is an object")
            positive = point.get("positive", True)
            if not isinstance(positive, bool):
                raise MessageError("positive is a boolean")
            parsed.append(
                PromptPoint(integer(point.get("x"), "x"), integer(point.get("y"), "y"), positive)
            )
        box = header.get("box")
        corners = None
        if box is not None:
            try:
                (x0, y0), (x1, y1) = box["min"], box["max"]
            except (KeyError, TypeError, ValueError):
                raise MessageError("box is {min: [x, y], max: [x, y]}") from None
            corners = (
                (integer(x0, "box x"), integer(y0, "box y")),
                (integer(x1, "box x"), integer(y1, "box y")),
            )
        return cls(
            id=integer(header.get("id"), "id", 1),
            axis=integer(header.get("axis"), "axis", 0, 2),
            slice=integer(header.get("slice"), "slice"),
            points=tuple(parsed),
            box=corners,
        )


def encode_mask(mask: bytes | bytearray | memoryview, width: int, height: int) -> bytes:
    """A slice's mask as the ``mask`` body: ``u32be`` run lengths alternating background and
    object, from background, over the pixels ``x + width·y``. ``mask`` holds one byte per pixel
    in that order, non-zero inside: ``array.T.astype("uint8").tobytes()`` of an array indexed
    ``[x, y]``."""
    if width <= 0 or height <= 0 or len(mask) != width * height:
        raise ValueError("the mask holds width * height bytes")
    runs: list[int] = []
    current, run = False, 0
    for value in bytes(mask):
        inside = value != 0
        if inside == current:
            run += 1
        else:
            runs.append(run)
            current, run = inside, 1
    runs.append(run)
    return b"".join(count.to_bytes(4, "big") for count in runs)


def decode_mask(body: bytes, width: int, height: int) -> bytearray:
    """The inverse of :func:`encode_mask`: one byte per pixel, 1 inside."""
    if len(body) % 4:
        raise MessageError("run lengths are 4 bytes each")
    out = bytearray()
    inside = False
    for offset in range(0, len(body), 4):
        count = int.from_bytes(body[offset : offset + 4], "big")
        out.extend(b"\x01" * count if inside else bytes(count))
        if len(out) > width * height:
            raise MessageError("the runs cover more than the slice")
        inside = not inside
    if len(out) != width * height:
        raise MessageError("the runs do not cover the slice")
    return out


def mask_message(
    prompt: Prompt,
    mask: bytes | bytearray | memoryview,
    width: int,
    height: int,
    *,
    score: float | None = None,
) -> Message:
    """The ``mask`` answering ``prompt``: ``mask`` as :func:`encode_mask` takes it."""
    fields: dict[str, Any] = {
        "id": prompt.id,
        "axis": prompt.axis,
        "slice": prompt.slice,
        "width": width,
        "height": height,
    }
    if score is not None:
        fields["score"] = min(1.0, max(0.0, float(score)))
    return Message.of("mask", encode_mask(mask, width, height), **fields)


def error_message(
    text: str, request: int | None = None, *, utterance: int | None = None
) -> Message:
    """An ``error``: what the processor could not answer (``request``: the prompt's ``id``;
    ``utterance``: the utterance's, in the ``transcribe`` mode)."""
    fields: dict[str, Any] = {"message": text[:2000]}
    if request is not None:
        fields["id"] = request
    if utterance is not None:
        fields["utterance"] = utterance
    return Message.of("error", **fields)


# --- The `transcribe` mode ---------------------------------------------------------------------

SAMPLE_RATE = 16_000
"""Audio of the ``transcribe`` mode: 16-bit signed little-endian PCM, mono, at this rate."""
MAX_CHUNK_BYTES = 64_000
"""The most audio one ``audio`` message carries: two seconds."""
MAX_UTTERANCE_SECONDS = 300
"""The longest utterance (`api-v1.md` §6.3): five minutes."""


def _positive(value: Any, what: str, low: int) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < low:
        raise MessageError(f"{what} is an integer from {low}")
    return value


@dataclass(frozen=True)
class AudioChunk:
    """An ``audio`` message of the ``transcribe`` mode: PCM samples of one utterance."""

    utterance: int
    chunk: int
    pcm: bytes
    """16-bit signed little-endian samples, mono, at :data:`SAMPLE_RATE`."""

    @property
    def seconds(self) -> float:
        return len(self.pcm) / 2 / SAMPLE_RATE

    @classmethod
    def of(cls, message: Message) -> AudioChunk:
        if message.type != "audio":
            raise MessageError(f"a {message.type} message is not audio")
        if len(message.body) % 2 or len(message.body) > MAX_CHUNK_BYTES:
            raise MessageError(f"audio is an even number of bytes, at most {MAX_CHUNK_BYTES}")
        return cls(
            utterance=_positive(message.header.get("utterance"), "utterance", 1),
            chunk=_positive(message.header.get("chunk"), "chunk", 0),
            pcm=message.body,
        )


def utterance_of(message: Message) -> int:
    """The utterance an ``end`` (or ``audio``) message is about."""
    return _positive(message.header.get("utterance"), "utterance", 1)


def partial_message(utterance: int, text: str) -> Message:
    """The text heard so far in ``utterance``, replacing the previous partial."""
    return Message.of("partial", utterance=utterance, text=text[:20_000])


def final_message(utterance: int, text: str) -> Message:
    """``utterance``'s text, once the member ended it: the last message about it."""
    return Message.of("final", utterance=utterance, text=text[:20_000])


Transcribe = Callable[[Session, bytes, bool], str]
"""A transcription function: the session, every sample of the utterance so far and whether it
ended (the final text) or not (a partial); returns the text."""


def transcription_handler(transcribe: Transcribe, *, partial_every: float = 0.5) -> SessionHandler:
    """A ``transcribe`` mode handler around ``transcribe``: it gathers each utterance's audio in
    memory (dropped once its final text is sent, and with the session), answers with a partial
    after every ``partial_every`` seconds of new audio, and with the final text on ``end``. Audio
    past :data:`MAX_UTTERANCE_SECONDS` is refused with an ``error``. The handler runs one message
    at a time, so ``transcribe`` may be slow: audio waits in order."""

    def handle(session: Session, message: Message) -> Message | None:
        held: dict[int, bytearray] = session.state.setdefault("utterances", {})
        heard: dict[int, float] = session.state.setdefault("heard", {})
        if message.type == "audio":
            chunk = AudioChunk.of(message)
            pcm = held.setdefault(chunk.utterance, bytearray())
            if (len(pcm) + len(chunk.pcm)) / 2 / SAMPLE_RATE > MAX_UTTERANCE_SECONDS:
                return error_message("The utterance is too long.", utterance=chunk.utterance)
            pcm.extend(chunk.pcm)
            seconds = len(pcm) / 2 / SAMPLE_RATE
            if seconds - heard.get(chunk.utterance, 0.0) < partial_every:
                return None
            heard[chunk.utterance] = seconds
            return partial_message(chunk.utterance, transcribe(session, bytes(pcm), False))
        if message.type == "end":
            utterance = utterance_of(message)
            pcm = held.pop(utterance, bytearray())
            heard.pop(utterance, None)
            return final_message(utterance, transcribe(session, bytes(pcm), True))
        return None

    return handle
