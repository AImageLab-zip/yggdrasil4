"""Interactive sessions in the SDK (WP-86): the message framing, the ``segment`` helpers, and
``ygg-processor serve``'s runner against the fake API with an in-memory WebSocket."""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, cast

import httpx2
import pytest
from fake_api import DESCRIPTOR_BYTES, FakeApi

from yggdrasil_processor import Message, Prompt, Runner, Session
from yggdrasil_processor.crypto import open_session_message, seal_session_message, session_key
from yggdrasil_processor.session import (
    MessageError,
    decode_mask,
    encode_mask,
    error_message,
    mask_message,
)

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
