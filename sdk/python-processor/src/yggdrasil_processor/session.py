"""Interactive sessions (``specs/processor/api-v1.md`` §6): ``ygg-processor serve``.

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

With volume results (``interaction.result`` ``volume``) the member sends ``add``, ``undo`` and
``reset``: :class:`Interaction`, :func:`request_of` and :func:`volume_messages`. With frame
results (``frames``, a video's object through every frame) the same messages carry a frame:
:class:`FrameInteraction` and :func:`frames_messages`.

The ``transcribe`` mode (live dictation) has :class:`AudioChunk`, :func:`partial_message`,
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
    "FrameInteraction",
    "Interaction",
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
    "frames_messages",
    "mask_message",
    "partial_message",
    "request_of",
    "transcription_handler",
    "volume_messages",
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
    return _runs(mask)


_BINARY = bytes([0] + [1] * 255)
"""Maps every non-zero byte to 1, so runs can be found with ``bytes.find``."""


def _runs(mask: bytes | bytearray | memoryview) -> bytes:
    """``u32be`` run lengths of ``mask``, alternating background and object from background."""
    flat = bytes(mask).translate(_BINARY)
    runs = bytearray()
    at, inside, total = 0, False, len(flat)
    while at < total:
        end = flat.find(b"\x00" if inside else b"\x01", at)
        if end < 0:
            end = total
        runs += (end - at).to_bytes(4, "big")
        at, inside = end, not inside
    if not runs:
        runs += bytes(4)
    return bytes(runs)


def decode_mask(body: bytes, width: int, height: int) -> bytearray:
    """The inverse of :func:`encode_mask`: one byte per pixel, 1 inside."""
    return _from_runs(body, width * height, "slice")


def _from_runs(body: bytes, total: int, what: str) -> bytearray:
    if len(body) % 4:
        raise MessageError("run lengths are 4 bytes each")
    out = bytearray()
    inside = False
    for offset in range(0, len(body), 4):
        count = int.from_bytes(body[offset : offset + 4], "big")
        if len(out) + count > total:
            raise MessageError(f"the runs cover more than the {what}")
        out.extend(b"\x01" * count if inside else bytes(count))
        inside = not inside
    if len(out) != total:
        raise MessageError(f"the runs do not cover the {what}")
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


# --- The `segment` mode with volume results (descriptor `interaction.result` `volume`) ----------

Corner = tuple[int, int, int]

REGION_BYTES = 768 * 1024
"""The most run-length bytes one ``volume`` message carries: under the relay's limit, with room
for its header and the seal."""


@dataclass(frozen=True)
class Interaction:
    """An ``add`` of the ``segment`` mode with volume results: one point, box or stroke on a slice.

    Positions are as for :class:`Prompt`. ``kind`` is ``point`` (:attr:`point`), ``box``
    (:attr:`corners`, included) or ``scribble`` or ``lasso`` (:attr:`corners`: the crop the
    stroke lies in, and :attr:`stroke`: one byte per pixel ``(x - x0) + w·(y - y0)`` of the crop,
    1 on the stroke). ``positive`` false: the interaction marks the background."""

    id: int
    axis: int
    slice: int
    positive: bool
    kind: str
    point: tuple[int, int] | None = None
    corners: tuple[tuple[int, int], tuple[int, int]] | None = None
    stroke: bytes | None = None

    @property
    def plane_axes(self) -> tuple[int, int]:
        """The index axes of ``x`` and ``y``."""
        first, second = (a for a in (0, 1, 2) if a != self.axis)
        return first, second

    @property
    def crop_size(self) -> tuple[int, int]:
        """The extents of :attr:`corners` along ``x`` and ``y`` (a box or a stroke)."""
        if self.corners is None:
            raise ValueError(f"a {self.kind} has no corners")
        (x0, y0), (x1, y1) = self.corners
        return x1 - x0 + 1, y1 - y0 + 1

    def voxel(self, x: int, y: int) -> Corner:
        """The voxel index ``(i, j, k)`` of pixel ``(x, y)`` of the slice."""
        index = [0, 0, 0]
        index[self.axis] = self.slice
        first, second = self.plane_axes
        index[first], index[second] = x, y
        return index[0], index[1], index[2]

    @classmethod
    def of(cls, message: Message) -> Interaction:
        header = message.header
        if message.type != "add":
            raise MessageError(f"a {message.type} message is not an add")
        positive = header.get("positive", True)
        if not isinstance(positive, bool):
            raise MessageError("positive is a boolean")
        request = _positive(header.get("id"), "id", 1)
        axis = _positive(header.get("axis"), "axis", 0)
        slice_ = _positive(header.get("slice"), "slice", 0)
        if axis > 2:
            raise MessageError("axis is 0, 1 or 2")
        given = [key for key in ("point", "box", "stroke") if key in header]
        if len(given) != 1:
            raise MessageError("an add holds exactly one of point, box and stroke")
        if given == ["point"]:
            point = header["point"]
            if not isinstance(point, dict):
                raise MessageError("point is {x, y}")
            xy = (_positive(point.get("x"), "x", 0), _positive(point.get("y"), "y", 0))
            return cls(request, axis, slice_, positive, "point", point=xy)
        value = header[given[0]]
        if not isinstance(value, dict):
            raise MessageError(f"{given[0]} is an object with min and max")
        try:
            (x0, y0), (x1, y1) = value["min"], value["max"]
        except (KeyError, TypeError, ValueError):
            raise MessageError(f"{given[0]} has min: [x, y] and max: [x, y]") from None
        corners = (
            (_positive(x0, "min x", 0), _positive(y0, "min y", 0)),
            (_positive(x1, "max x", 0), _positive(y1, "max y", 0)),
        )
        if corners[1][0] < corners[0][0] or corners[1][1] < corners[0][1]:
            raise MessageError("max is at least min")
        if given == ["box"]:
            return cls(request, axis, slice_, positive, "box", corners=corners)
        kind = value.get("kind")
        if kind not in ("scribble", "lasso"):
            raise MessageError("a stroke's kind is scribble or lasso")
        width = corners[1][0] - corners[0][0] + 1
        height = corners[1][1] - corners[0][1] + 1
        stroke = bytes(_from_runs(message.body, width * height, "stroke's crop"))
        return cls(request, axis, slice_, positive, str(kind), corners=corners, stroke=stroke)


def request_of(message: Message) -> int:
    """The ``id`` of an ``undo`` or ``reset`` (or any member message), for its answer."""
    return _positive(message.header.get("id"), "id", 1)


def volume_messages(
    request: int,
    region: bytes | bytearray | memoryview | None = None,
    low: Corner | None = None,
    high: Corner | None = None,
) -> list[Message]:
    """The ``volume`` messages answering ``request``: the object's new mask over the region from
    voxel ``low`` to ``high`` (corners included), or, without a region, that nothing changed.

    ``region`` holds one byte per voxel of the region, non-zero inside, ``i`` fastest:
    ``array[i0:i1 + 1, j0:j1 + 1, k0:k1 + 1].tobytes(order="F")`` of an array indexed
    ``[i, j, k]``. A region whose run lengths would not fit in one message is sent as slabs of
    consecutive ``k``; the last message says ``last``."""
    if region is None or low is None or high is None:
        return [Message.of("volume", id=request, last=True)]
    width, height, depth = (high[a] - low[a] + 1 for a in range(3))
    if min(width, height, depth) <= 0 or len(region) != width * height * depth:
        raise ValueError("the region holds one byte per voxel from low to high")
    plane = width * height
    slabs: list[tuple[int, int, bytes]] = []
    pending = [(0, depth)]
    while pending:
        start, stop = pending.pop()
        runs = _runs(memoryview(region)[start * plane : stop * plane])
        if len(runs) > REGION_BYTES and stop - start > 1:
            middle = (start + stop) // 2
            pending += [(middle, stop), (start, middle)]
            continue
        if len(runs) > REGION_BYTES:
            raise ValueError("one slice of the region does not fit in a message")
        slabs.append((start, stop, runs))
    messages = []
    for number, (start, stop, runs) in enumerate(slabs):
        fields: dict[str, Any] = {
            "id": request,
            "min": [low[0], low[1], low[2] + start],
            "max": [high[0], high[1], low[2] + stop - 1],
        }
        if number == len(slabs) - 1:
            fields["last"] = True
        messages.append(Message.of("volume", runs, **fields))
    return messages


# --- The `segment` mode with frame results (descriptor `interaction.result` `frames`) ----------


@dataclass(frozen=True)
class FrameInteraction:
    """An ``add`` of the ``segment`` mode with frame results: one point or box on one frame of a
    video (the target series' video asset).

    ``frame`` is zero-based, in presentation order (as an annotation's ``frame``); ``x`` is the
    column and ``y`` the row of the frame's pixel grid, from its top-left pixel. ``kind`` is
    ``point`` (:attr:`point`, ``positive`` false: a point outside the object) or ``box``
    (:attr:`corners`, included; always positive)."""

    id: int
    frame: int
    positive: bool
    kind: str
    point: tuple[int, int] | None = None
    corners: tuple[tuple[int, int], tuple[int, int]] | None = None

    @classmethod
    def of(cls, message: Message) -> FrameInteraction:
        header = message.header
        if message.type != "add":
            raise MessageError(f"a {message.type} message is not an add")
        positive = header.get("positive", True)
        if not isinstance(positive, bool):
            raise MessageError("positive is a boolean")
        request = _positive(header.get("id"), "id", 1)
        frame = _positive(header.get("frame"), "frame", 0)
        given = [key for key in ("point", "box") if key in header]
        if len(given) != 1:
            raise MessageError("an add holds exactly one of point and box")
        if given == ["point"]:
            point = header["point"]
            if not isinstance(point, dict):
                raise MessageError("point is {x, y}")
            xy = (_positive(point.get("x"), "x", 0), _positive(point.get("y"), "y", 0))
            return cls(request, frame, positive, "point", point=xy)
        box = header["box"]
        if not isinstance(box, dict):
            raise MessageError("box is an object with min and max")
        try:
            (x0, y0), (x1, y1) = box["min"], box["max"]
        except (KeyError, TypeError, ValueError):
            raise MessageError("box has min: [x, y] and max: [x, y]") from None
        corners = (
            (_positive(x0, "min x", 0), _positive(y0, "min y", 0)),
            (_positive(x1, "max x", 0), _positive(y1, "max y", 0)),
        )
        if corners[1][0] < corners[0][0] or corners[1][1] < corners[0][1]:
            raise MessageError("max is at least min")
        return cls(request, frame, True, "box", corners=corners)


def frames_messages(
    request: int,
    region: bytes | bytearray | memoryview | None = None,
    low: Corner | None = None,
    high: Corner | None = None,
) -> list[Message]:
    """The ``frames`` messages answering ``request``: the object's new mask over the region from
    ``low`` to ``high`` (``(x, y, frame)`` corners, included), or, without a region, that nothing
    changed.

    ``region`` holds one byte per pixel of the region, non-zero inside, ``x`` fastest, then
    ``y``, then the frame: ``mask[f0:f1 + 1, y0:y1 + 1, x0:x1 + 1].tobytes()`` of a C-ordered
    array indexed ``[frame, y, x]`` (frames by rows by columns). A region whose run lengths
    would not fit in one message is sent as slabs of consecutive frames; the last message says
    ``last``."""
    return [
        Message({**message.header, "type": "frames"}, message.body)
        for message in volume_messages(request, region, low, high)
    ]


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
