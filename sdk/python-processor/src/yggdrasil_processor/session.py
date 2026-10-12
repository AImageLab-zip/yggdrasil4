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
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from .job import Job

__all__ = [
    "MAX_MESSAGE_BYTES",
    "Message",
    "Prompt",
    "PromptPoint",
    "Session",
    "SessionHandler",
    "SessionSocket",
    "decode_mask",
    "encode_mask",
    "error_message",
    "mask_message",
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


def error_message(text: str, request: int | None = None) -> Message:
    """An ``error``: what the processor could not answer (``request``: the prompt's ``id``)."""
    fields: dict[str, Any] = {"message": text[:2000]}
    if request is not None:
        fields["id"] = request
    return Message.of("error", **fields)
