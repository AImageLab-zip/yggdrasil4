"""Interactive sessions in the SDK: the message framing, the ``segment`` helpers, and
``ygg-processor serve``'s runner against the fake API with an in-memory WebSocket."""

from __future__ import annotations

import asyncio
import contextlib
import importlib
import json
import sys
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, cast

import httpx2
import pytest
from fake_api import DESCRIPTOR_BYTES, FakeApi

from yggdrasil_processor import AudioChunk, Message, Prompt, Runner, Session, transcription_handler
from yggdrasil_processor.crypto import open_session_message, seal_session_message, session_key
from yggdrasil_processor.session import (
    MAX_CHUNK_BYTES,
    MAX_UTTERANCE_SECONDS,
    REGION_BYTES,
    SAMPLE_RATE,
    FrameInteraction,
    Interaction,
    MessageError,
    decode_mask,
    encode_mask,
    error_message,
    final_message,
    frames_messages,
    mask_message,
    partial_message,
    request_of,
    volume_messages,
)

EXAMPLES = Path(__file__).parents[1] / "examples"

# --- Framing and helpers -----------------------------------------------------------------------


def test_messages_round_trip() -> None:
    message = Message.of("mask", b"\x00\x01body", id=3, width=2)
    data = message.encode()
    assert int.from_bytes(data[:4], "big") == len(b'{"type":"mask","id":3,"width":2}')
    decoded = Message.decode(data)
    assert (decoded.type, decoded.header["id"], decoded.body) == ("mask", 3, b"\x00\x01body")
    assert Message.decode(Message.of("ready").encode()).body == b""
    for bad in (b"", b"\x00\x00\x00\x09{}", b"\x00\x00\x00\x02[]", b"\x00\x00\x00\x02{}"):
        with pytest.raises(MessageError):
            Message.decode(bad)


def test_prompts_are_checked() -> None:
    header = {
        "type": "prompt",
        "id": 4,
        "axis": 2,
        "slice": 7,
        "points": [{"x": 1, "y": 2, "positive": True}, {"x": 3, "y": 4, "positive": False}],
        "box": {"min": [0, 0], "max": [5, 6]},
    }
    prompt = Prompt.of(Message(header))
    assert (prompt.id, prompt.axis, prompt.slice, prompt.plane_axes) == (4, 2, 7, (0, 1))
    assert [p.positive for p in prompt.points] == [True, False]
    assert prompt.box == ((0, 0), (5, 6))
    for change in (
        {"axis": 3},
        {"id": 0},
        {"slice": -1},
        {"points": [{"x": -1, "y": 0}]},
        {"points": [{"x": 1, "y": 0, "positive": "yes"}]},
        {"box": {"min": [0]}},
        {"points": None},
        {"axis": True},
    ):
        with pytest.raises(MessageError):
            Prompt.of(Message({**header, **change}))
    with pytest.raises(MessageError):
        Prompt.of(Message.of("ready"))


def test_adds_are_checked() -> None:
    base = {"type": "add", "id": 5, "axis": 0, "slice": 3, "positive": False}
    point = Interaction.of(Message({**base, "point": {"x": 1, "y": 2}}))
    assert (point.kind, point.point, point.positive) == ("point", (1, 2), False)
    assert point.plane_axes == (1, 2)
    assert point.voxel(1, 2) == (3, 1, 2)
    box = Interaction.of(Message({**base, "box": {"min": [1, 2], "max": [4, 2]}}))
    assert (box.kind, box.corners, box.crop_size) == ("box", ((1, 2), (4, 2)), (4, 1))
    crop = bytes([0, 1, 1, 0, 0, 1])
    stroke = Interaction.of(
        Message(
            {**base, "positive": True, "stroke": {"kind": "lasso", "min": [2, 3], "max": [4, 4]}},
            encode_mask(crop, 3, 2),
        )
    )
    assert (stroke.kind, stroke.crop_size, stroke.stroke) == ("lasso", (3, 2), crop)
    for change in (
        {"point": {"x": 1, "y": 2}, "box": {"min": [0, 0], "max": [1, 1]}},
        {},
        {"point": {"x": -1, "y": 0}},
        {"box": {"min": [3, 0], "max": [1, 1]}},
        {"stroke": {"kind": "spray", "min": [0, 0], "max": [1, 1]}},
        {"point": {"x": 1, "y": 1}, "axis": 3},
        {"point": {"x": 1, "y": 1}, "positive": 1},
    ):
        with pytest.raises(MessageError):
            Interaction.of(Message({**base, **change}))
    with pytest.raises(MessageError):  # the runs do not cover the crop
        stroke_header = {"kind": "scribble", "min": [0, 0], "max": [1, 1]}
        Interaction.of(Message({**base, "stroke": stroke_header}, b""))
    assert request_of(Message.of("undo", id=9)) == 9


def test_volume_answers_carry_the_region_that_changed() -> None:
    (unchanged,) = volume_messages(3)
    assert unchanged.header == {"type": "volume", "id": 3, "last": True} and unchanged.body == b""
    region = bytes([0, 1, 1, 0, 0, 0, 1, 1])  # 2 by 2 by 2, i fastest
    (one,) = volume_messages(4, region, (2, 3, 4), (3, 4, 5))
    assert one.header == {
        "type": "volume",
        "id": 4,
        "min": [2, 3, 4],
        "max": [3, 4, 5],
        "last": True,
    }
    assert bytes(decode_mask(one.body, 8, 1)) == region
    with pytest.raises(ValueError):
        volume_messages(4, region, (0, 0, 0), (2, 2, 2))


def test_a_large_region_comes_in_slabs_of_k() -> None:
    width, height, depth = 64, 64, 128
    region = bytes([0, 1]) * (width * height * depth // 2)  # the most runs a region can have
    messages = volume_messages(7, region, (1, 2, 3), (64, 65, 130))
    assert len(messages) > 1
    assert all(len(m.body) <= REGION_BYTES for m in messages)
    assert [m.header.get("last") for m in messages] == [None] * (len(messages) - 1) + [True]
    rebuilt = bytearray()
    expected_k = 3
    for message in messages:
        low, high = message.header["min"], message.header["max"]
        assert (low[:2], high[:2], low[2]) == ([1, 2], [64, 65], expected_k)
        slab = (high[2] - low[2] + 1) * width * height
        rebuilt += decode_mask(message.body, slab, 1)
        expected_k = high[2] + 1
    assert expected_k == 131 and bytes(rebuilt) == region


def test_frame_adds_are_checked() -> None:
    base = {"type": "add", "id": 5, "frame": 7, "positive": False}
    point = FrameInteraction.of(Message({**base, "point": {"x": 1, "y": 2}}))
    assert (point.kind, point.frame, point.point, point.positive) == ("point", 7, (1, 2), False)
    box = FrameInteraction.of(Message({**base, "box": {"min": [1, 2], "max": [4, 2]}}))
    assert (box.kind, box.corners, box.positive) == ("box", ((1, 2), (4, 2)), True)
    for change in (
        {"point": {"x": 1, "y": 2}, "box": {"min": [0, 0], "max": [1, 1]}},
        {},
        {"point": {"x": -1, "y": 0}},
        {"box": {"min": [3, 0], "max": [1, 1]}},
        {"point": {"x": 1, "y": 1}, "frame": -1},
        {"point": {"x": 1, "y": 1}, "frame": None},
        {"point": {"x": 1, "y": 1}, "positive": 1},
        {"stroke": {"kind": "lasso", "min": [0, 0], "max": [1, 1]}},
    ):
        with pytest.raises(MessageError):
            FrameInteraction.of(Message({**base, **change}))


def test_frames_answers_carry_the_region_that_changed() -> None:
    (unchanged,) = frames_messages(3)
    assert unchanged.header == {"type": "frames", "id": 3, "last": True} and unchanged.body == b""
    region = bytes([0, 1, 1, 0, 0, 0, 1, 1])  # 2 frames of 2 by 2, x fastest
    (one,) = frames_messages(4, region, (2, 3, 4), (3, 4, 5))
    assert one.header == {
        "type": "frames",
        "id": 4,
        "min": [2, 3, 4],
        "max": [3, 4, 5],
        "last": True,
    }
    assert bytes(decode_mask(one.body, 8, 1)) == region
    width, height, frames = 64, 64, 128
    busy = bytes([0, 1]) * (width * height * frames // 2)
    slabs = frames_messages(7, busy, (0, 0, 10), (63, 63, 137))
    assert len(slabs) > 1 and all(m.type == "frames" for m in slabs)
    assert slabs[0].header["min"][2] == 10 and slabs[-1].header["max"][2] == 137
    assert [m.header.get("last") for m in slabs] == [None] * (len(slabs) - 1) + [True]


def test_masks_are_run_lengths() -> None:
    mask = bytes([0, 0, 1, 1, 1, 0, 1, 0, 0])
    body = encode_mask(mask, 3, 3)
    runs = [int.from_bytes(body[i : i + 4], "big") for i in range(0, len(body), 4)]
    assert runs == [2, 3, 1, 1, 2]
    assert bytes(decode_mask(body, 3, 3)) == mask
    starts_inside = encode_mask(bytes([5, 0]), 2, 1)
    assert [int.from_bytes(starts_inside[i : i + 4], "big") for i in (0, 4, 8)] == [0, 1, 1]
    assert bytes(decode_mask(starts_inside, 2, 1)) == b"\x01\x00"
    assert encode_mask(bytes(4), 2, 2) == (4).to_bytes(4, "big")
    with pytest.raises(ValueError):
        encode_mask(bytes(3), 2, 2)
    with pytest.raises(MessageError):
        decode_mask((5).to_bytes(4, "big"), 2, 2)
    with pytest.raises(MessageError):
        decode_mask((3).to_bytes(4, "big"), 2, 2)
    prompt = Prompt(id=2, axis=0, slice=1, points=())
    answer = mask_message(prompt, mask, 3, 3, score=7)
    assert answer.header == {
        "type": "mask",
        "id": 2,
        "axis": 0,
        "slice": 1,
        "width": 3,
        "height": 3,
        "score": 1.0,
    }
    assert error_message("x" * 3000, 2).header["message"] == "x" * 2000


# --- Serving -----------------------------------------------------------------------------------


class Member:
    """The member's client at the other end of the relay: seals and opens as the web app does."""

    def __init__(self, fake: FakeApi, job: str) -> None:
        self.fake = fake
        self.job = job
        self.key = session_key(fake.parameters_keys[job], job)
        self.inbox: asyncio.Queue[bytes | str] = asyncio.Queue()
        self.outbox: list[bytes] = []
        self.sent = 0
        self.url = ""
        self.headers: dict[str, str] = {}

    def prompt(self, message: Message, *, seq: int | None = None) -> None:
        sealed = seal_session_message(
            self.key,
            message.encode(),
            project_id=self.fake.project,
            job_id=self.job,
            sender="member",
            seq=self.sent if seq is None else seq,
        )
        self.sent += 1
        self.inbox.put_nowait(sealed)

    def end(self, reason: str = "member-left") -> None:
        self.inbox.put_nowait(json.dumps({"event": "ended", "reason": reason}))

    def received(self) -> list[Message]:
        return [
            Message.decode(
                open_session_message(
                    self.key,
                    sealed,
                    project_id=self.fake.project,
                    job_id=self.job,
                    sender="processor",
                    seq=n,
                )
            )
            for n, sealed in enumerate(self.outbox)
        ]

    @contextlib.asynccontextmanager
    async def connect(self, url: str, headers: dict[str, str]) -> AsyncIterator[Any]:
        self.url, self.headers = url, headers
        member = self

        class Socket:
            async def send(self, message: bytes) -> None:
                member.outbox.append(message)

            async def recv(self) -> bytes | str:
                return await member.inbox.get()

        yield Socket()


def session_job(fake: FakeApi) -> str:
    job = fake.add_job(b"volume", parameters=b"{}")
    fake.queue[-1]["session"] = True
    return job


def serving(fake: FakeApi, handler: Any, member: Member, tmp_path: Path) -> Runner:
    http = httpx2.AsyncClient(transport=fake.transport(), base_url="https://api.test")
    return Runner(
        None,
        session_handler=handler,
        connect=member.connect,
        processor_id=fake.processor_id,
        token=fake.token,
        keys=fake.keys,
        descriptor=DESCRIPTOR_BYTES,
        state_path=tmp_path / "trust.json",
        api=http,
        work_dir=tmp_path,
        wait=0,
        root=fake.root,
    )


def echo(session: Session, message: Message) -> Message | list[Message] | None:
    """Answers a prompt with a one-pixel mask; ``boom`` fails; ``twice`` answers twice."""
    session.state["seen"] = session.state.get("seen", 0) + 1
    if message.type == "boom":
        raise RuntimeError("no model")
    if message.type == "twice":
        return [Message.of("one"), Message.of("two")]
    if message.type != "prompt":
        return None
    prompt = Prompt.of(message)
    assert session.job.parameters == {"gain": 2}
    return mask_message(prompt, b"\x01", 1, 1, score=session.state["seen"] / 10)


async def until(condition: Any, seconds: float = 10) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + seconds
    while not condition():
        assert loop.time() < deadline, "timed out"
        await asyncio.sleep(0.01)


def test_a_session_is_served_until_it_ends(tmp_path: Path) -> None:
    fake = FakeApi()
    batch = fake.add_job(b"batch")
    job = session_job(fake)
    member = Member(fake, job)
    prompt: dict[str, Any] = {"id": 1, "axis": 2, "slice": 0, "points": [{"x": 0, "y": 0}]}

    async def scenario() -> None:
        runner = serving(fake, echo, member, tmp_path)
        task = asyncio.ensure_future(runner.run(max_jobs=1))
        await until(lambda: len(member.outbox) == 1)
        member.prompt(Message.of("prompt", **prompt))
        member.prompt(Message.of("boom", id=2))
        member.prompt(Message.of("unknown"))
        member.prompt(Message.of("twice"))
        member.prompt(Message.of("prompt", **{**prompt, "id": 3}))
        await until(lambda: len(member.outbox) == 6)
        member.end()
        await task

    asyncio.run(scenario())
    ready, mask, error, one, two, again = member.received()
    assert ready.type == "ready"
    assert (mask.type, mask.header["id"], mask.header["score"]) == ("mask", 1, 0.1)
    assert decode_mask(mask.body, 1, 1) == b"\x01"
    assert (error.type, error.header) == (
        "error",
        {"type": "error", "message": "RuntimeError: no model", "id": 2},
    )
    assert (one.type, two.type) == ("one", "two")
    assert again.header["id"] == 3
    assert fake.status[job] == "succeeded"
    # The batch job stays queued: a serving process never claims it.
    assert fake.status[batch] == "queued"
    assert member.url.startswith(
        f"wss://api.test/v1/processors/{fake.processor_id}/jobs/{job}/session?lease="
    )
    assert member.headers == {"Authorization": f"Bearer {fake.token}"}


def test_a_message_that_does_not_open_ends_the_session(tmp_path: Path) -> None:
    fake = FakeApi()
    job = session_job(fake)
    member = Member(fake, job)

    async def scenario() -> None:
        runner = serving(fake, echo, member, tmp_path)
        task = asyncio.ensure_future(runner.run(max_jobs=1))
        await until(lambda: len(member.outbox) == 1)
        # Out of order: the server dropped message 0.
        member.prompt(Message.of("prompt", id=1, axis=0, slice=0, points=[]), seq=1)
        await task

    asyncio.run(scenario())
    assert [m.type for m in member.received()] == ["ready"]
    assert fake.status[job] == "succeeded"


def test_a_cancelled_session_stops(tmp_path: Path) -> None:
    fake = FakeApi()
    job = session_job(fake)
    member = Member(fake, job)

    async def scenario() -> None:
        runner = serving(fake, echo, member, tmp_path)
        task = asyncio.ensure_future(runner.run(max_jobs=1))
        await until(lambda: len(member.outbox) == 1)
        fake.status[job] = "cancelled"
        await asyncio.wait_for(task, 10)

    asyncio.run(scenario())
    assert fake.status[job] == "cancelled"
    assert "complete" not in fake.calls


def test_serving_needs_a_session(tmp_path: Path) -> None:
    fake = FakeApi()
    job = fake.add_job(b"x", parameters=b"{}")
    fake.queue[-1]["session"] = True
    del fake.queue[-1]["parameters"]
    fake.queue[-1]["statement"] = fake.job_statement(fake.queue[-1])
    member = Member.__new__(Member)
    member.outbox, member.inbox = [], asyncio.Queue()

    asyncio.run(serving(fake, echo, member, tmp_path).run(max_jobs=1))
    assert fake.status[job] == "failed"
    with pytest.raises(ValueError):
        Runner(
            cast("Any", echo),
            session_handler=echo,
            processor_id="x",
            token="t",  # noqa: S106
            keys=fake.keys,
            descriptor=DESCRIPTOR_BYTES,
            state_path=tmp_path / "t.json",
            api=httpx2.AsyncClient(),
        )


# --- The `transcribe` mode -------------------------------------------------------------


def test_audio_chunks_are_checked() -> None:
    chunk = AudioChunk.of(Message.of("audio", b"\x01\x00" * 8000, utterance=2, chunk=5))
    assert (chunk.utterance, chunk.chunk, chunk.seconds) == (2, 5, 0.5)
    for header, body in (
        ({"utterance": 0, "chunk": 0}, b""),
        ({"utterance": 1, "chunk": -1}, b""),
        ({"utterance": True, "chunk": 0}, b""),
        ({"utterance": 1, "chunk": 0}, b"\x00"),
        ({"utterance": 1, "chunk": 0}, bytes(MAX_CHUNK_BYTES + 2)),
    ):
        with pytest.raises(MessageError):
            AudioChunk.of(Message.of("audio", body, **header))
    with pytest.raises(MessageError):
        AudioChunk.of(Message.of("end", utterance=1))
    assert partial_message(3, "so far").header == {
        "type": "partial",
        "utterance": 3,
        "text": "so far",
    }
    assert final_message(3, "done").header == {"type": "final", "utterance": 3, "text": "done"}
    assert error_message("no", utterance=4).header == {
        "type": "error",
        "message": "no",
        "utterance": 4,
    }


def test_the_transcription_handler_answers_partials_and_finals() -> None:
    calls: list[tuple[int, bool]] = []

    def transcribe(session: Session, pcm: bytes, final: bool) -> str:
        calls.append((len(pcm), final))
        return f"{len(pcm) // 2} samples{' (final)' if final else ''}"

    handle = transcription_handler(transcribe, partial_every=0.5)
    session = Session(job=cast("Any", None))
    quarter = bytes(8000)  # a quarter of a second
    answers = [
        handle(session, Message.of("audio", quarter, utterance=1, chunk=n)) for n in range(5)
    ]
    assert [a and a.header for a in answers] == [
        None,
        {"type": "partial", "utterance": 1, "text": "8000 samples"},
        None,
        {"type": "partial", "utterance": 1, "text": "16000 samples"},
        None,
    ]
    final = handle(session, Message.of("end", utterance=1))
    assert final is not None
    assert final.header == {"type": "final", "utterance": 1, "text": "20000 samples (final)"}
    # The utterance's audio is dropped once its final text is out.
    assert session.state["utterances"] == {}
    assert calls == [(16000, False), (32000, False), (40000, True)]
    assert handle(session, Message.of("ready")) is None
    # Five minutes at most.
    session.state["utterances"][2] = bytearray(MAX_UTTERANCE_SECONDS * SAMPLE_RATE * 2)
    too_long = handle(session, Message.of("audio", quarter, utterance=2, chunk=0))
    assert too_long is not None and too_long.type == "error"
    assert too_long.header["utterance"] == 2


def _scripted() -> Any:
    sys.path.insert(0, str(EXAMPLES / "scripted-captions"))
    try:
        return importlib.import_module("scripted_captions")
    finally:
        sys.path.pop(0)


def test_a_transcription_session_reads_nothing_and_streams_text(tmp_path: Path) -> None:
    """A `transcribe` session's lease holds no objects (api-v1 §6.3); the scripted test
    processor answers audio with partial text and the end with the whole script."""
    scripted = _scripted()
    fake = FakeApi()
    job = session_job(fake)
    lease = fake.queue[-1]
    lease["objects"] = []
    lease["statement"] = fake.job_statement(lease)
    member = Member(fake, job)
    second = bytes(32000)

    async def scenario() -> None:
        runner = serving(fake, scripted.handle, member, tmp_path)
        task = asyncio.ensure_future(runner.run(max_jobs=1))
        await until(lambda: len(member.outbox) == 1)
        for n in range(3):
            member.prompt(Message.of("audio", second, utterance=1, chunk=n))
        member.prompt(Message.of("end", utterance=1))
        await until(lambda: len(member.outbox) == 5)
        member.end()
        await task

    asyncio.run(scenario())
    ready, *partials, final = member.received()
    assert ready.type == "ready"
    words = scripted.SCRIPT.split()
    assert [(m.type, m.header["text"]) for m in partials] == [
        ("partial", " ".join(words[:2])),
        ("partial", " ".join(words[:4])),
        ("partial", " ".join(words[:6])),
    ]
    assert (final.type, final.header["utterance"], final.header["text"]) == (
        "final",
        1,
        scripted.SCRIPT,
    )
    assert fake.status[job] == "succeeded"


def test_the_example_descriptors_are_interactive() -> None:
    for name, file, mode in (
        ("region-grow", "descriptor.json", "segment"),
        ("region-grow", "descriptor-volume.json", "segment"),
        ("region-grow", "descriptor-frames.json", "segment"),
        ("scripted-captions", "descriptor.json", "transcribe"),
    ):
        descriptor = json.loads((EXAMPLES / name / file).read_text("utf-8"))
        assert descriptor["triggers"] == ["interactive"]
        assert descriptor["interaction"]["mode"] == mode


def test_region_grow_answers_in_3d() -> None:
    """The 3D test processor holds one object: adds grow it on any slice, undo and reset change
    it back, and each answer is the region that changed."""
    np = pytest.importorskip("numpy")
    sys.path.insert(0, str(EXAMPLES / "region-grow"))
    try:
        region_grow = importlib.import_module("region_grow")
    finally:
        sys.path.pop(0)
    volume = np.zeros((8, 9, 10))
    volume[2:5, 3:7, 1:9] = 500  # a block, 3 by 4 by 8
    job = cast(Any, type("FakeJob", (), {"parameters": {"tolerance": 100}})())
    session = Session(job=job, state={"volume": volume})
    mirror = np.zeros(volume.shape, dtype=np.uint8)

    def send(message: Message) -> list[Message]:
        answers: list[Message] = region_grow.handle_volume(session, message)
        assert answers and answers[-1].header.get("last") is True
        for answer in answers:
            assert answer.type == "volume"
            if "min" in answer.header:
                low, high = answer.header["min"], answer.header["max"]
                shape = tuple(h - lo + 1 for lo, h in zip(low, high, strict=True))
                region = decode_mask(answer.body, int(np.prod(shape)), 1)
                mirror[low[0] : high[0] + 1, low[1] : high[1] + 1, low[2] : high[2] + 1] = (
                    np.frombuffer(bytes(region), dtype=np.uint8).reshape(shape, order="F")
                )
        return answers

    send(Message.of("add", id=1, axis=2, slice=4, positive=True, point={"x": 3, "y": 4}))
    assert mirror.sum() == 3 * 4 * 8  # grown through every slice of the block
    crop = bytes([1, 1, 1])  # a background scribble on slice j = 0, from (0, 0) to (2, 0)
    send(
        Message.of(
            "add",
            encode_mask(crop, 3, 1),
            id=2,
            axis=1,
            slice=0,
            positive=False,
            stroke={"kind": "scribble", "min": [0, 0], "max": [2, 0]},
        )
    )
    assert mirror.sum() == 3 * 4 * 8  # outside the block: nothing changed
    send(Message.of("add", id=3, axis=0, slice=3, positive=False, point={"x": 4, "y": 2}))
    assert mirror.sum() == 0
    send(Message.of("undo", id=4))
    assert mirror.sum() == 3 * 4 * 8
    (nothing,) = send(Message.of("undo", id=5))  # one level only
    assert "min" not in nothing.header
    send(Message.of("reset", id=6))
    assert mirror.sum() == 0
    outside = region_grow.handle_volume(
        session, Message.of("add", id=7, axis=2, slice=10, positive=True, point={"x": 0, "y": 0})
    )
    assert outside[0].type == "error"


def test_region_grow_answers_through_a_video() -> None:
    """The video stand-in holds one object through every frame: adds on any frame change it on
    all of them, undo and reset change it back, and each answer is the region that changed."""
    np = pytest.importorskip("numpy")
    sys.path.insert(0, str(EXAMPLES / "region-grow"))
    try:
        region_grow = importlib.import_module("region_grow")
    finally:
        sys.path.pop(0)
    frames, height, width = 5, 48, 64
    session = Session(job=cast(Any, None), state={"video": (frames, height, width)})
    mirror = np.zeros((frames, height, width), dtype=np.uint8)

    def send(message: Message) -> list[Message]:
        answers: list[Message] = region_grow.handle_frames(session, message)
        assert answers and answers[-1].header.get("last") is True
        for answer in answers:
            assert answer.type == "frames"
            if "min" in answer.header:
                (x0, y0, f0), (x1, y1, f1) = answer.header["min"], answer.header["max"]
                shape = (f1 - f0 + 1, y1 - y0 + 1, x1 - x0 + 1)
                region = decode_mask(answer.body, int(np.prod(shape)), 1)
                mirror[f0 : f1 + 1, y0 : y1 + 1, x0 : x1 + 1] = np.frombuffer(
                    bytes(region), dtype=np.uint8
                ).reshape(shape)
        return answers

    send(Message.of("add", id=1, frame=2, positive=True, box={"min": [10, 5], "max": [19, 8]}))
    assert mirror.sum() == frames * 10 * 4 and mirror[:, 5:9, 10:20].all()
    send(Message.of("add", id=2, frame=0, positive=True, point={"x": 40, "y": 30}))
    assert mirror[4, 30, 40] == 1 and mirror[0, 30, 40] == 1
    send(Message.of("add", id=3, frame=4, positive=False, point={"x": 40, "y": 30}))
    assert mirror[:, 30, 40].sum() == 0 and mirror[:, 5:9, 10:20].all()
    send(Message.of("undo", id=4))
    assert mirror[:, 30, 40].all()
    (nothing,) = send(Message.of("undo", id=5))  # one level only
    assert "min" not in nothing.header
    send(Message.of("reset", id=6))
    assert mirror.sum() == 0
    outside = region_grow.handle_frames(
        session, Message.of("add", id=7, frame=5, positive=True, point={"x": 0, "y": 0})
    )
    assert outside[0].type == "error"
