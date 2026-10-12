"""An in-process WebSocket client of the app (the ASGI WebSocket protocol), for the interactive
sessions' sockets (WP-86): the tests' HTTP clients cannot open WebSockets."""

import asyncio
import json
from collections.abc import MutableMapping
from typing import Any
from urllib.parse import urlsplit

import httpx2
from conftest import WEB_ORIGIN
from fastapi import FastAPI

from ygg_api.auth.cookies import ACCESS_COOKIE


class Socket:
    """A WebSocket client of the app, in-process (the ASGI WebSocket protocol)."""

    def __init__(self, app: FastAPI, url: str, headers: dict[str, str]) -> None:
        parts = urlsplit(url)
        self.scope: dict[str, Any] = {
            "type": "websocket",
            "asgi": {"version": "3.0"},
            "scheme": "wss",
            "server": ("test", 443),
            "client": ("127.0.0.1", 50000),
            "root_path": "",
            "path": parts.path,
            "raw_path": parts.path.encode(),
            "query_string": parts.query.encode(),
            "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
            "subprotocols": [],
        }
        self.app = app
        self.to_app: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.from_app: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.task: asyncio.Task[None] | None = None
        self.closed: dict[str, Any] | None = None

    async def __aenter__(self) -> Socket:
        async def receive() -> dict[str, Any]:
            return await self.to_app.get()

        async def send(message: MutableMapping[str, Any]) -> None:
            await self.from_app.put(dict(message))

        self.task = asyncio.create_task(self.app(self.scope, receive, send))
        await self.to_app.put({"type": "websocket.connect"})
        accepted = await asyncio.wait_for(self.from_app.get(), 5)
        assert accepted["type"] == "websocket.accept", accepted
        return self

    async def __aexit__(self, *exc: object) -> None:
        if self.closed is None:
            await self.to_app.put({"type": "websocket.disconnect", "code": 1000})
        assert self.task is not None
        await asyncio.wait_for(self.task, 15)

    async def receive(self, seconds: float = 10) -> bytes | dict[str, Any]:
        """The next frame (bytes or a decoded text event), or the close message."""
        message = await asyncio.wait_for(self.from_app.get(), seconds)
        if message["type"] == "websocket.close":
            self.closed = message
            return message
        if message.get("bytes") is not None:
            return bytes(message["bytes"])
        decoded: dict[str, Any] = json.loads(message["text"])
        return decoded

    async def event(self, seconds: float = 10) -> dict[str, Any]:
        item = await self.receive(seconds)
        assert isinstance(item, dict), item
        return item

    async def frame(self, seconds: float = 10) -> bytes:
        item = await self.receive(seconds)
        assert isinstance(item, bytes), item
        return item

    async def send(self, frame: bytes) -> None:
        await self.to_app.put({"type": "websocket.receive", "bytes": frame})

    async def send_text(self, text: str) -> None:
        await self.to_app.put({"type": "websocket.receive", "text": text})

    async def close(self) -> None:
        await self.to_app.put({"type": "websocket.disconnect", "code": 1000})

    async def closing(self, seconds: float = 15) -> dict[str, Any]:
        """Reads until the server closes; returns the close message."""
        while True:
            item = await self.receive(seconds)
            if isinstance(item, dict) and item.get("type") == "websocket.close":
                return item


def member_headers(http: httpx2.AsyncClient, origin: str | None = WEB_ORIGIN) -> dict[str, str]:
    headers = {}
    token = http.cookies.get(ACCESS_COOKIE)
    if token:
        headers["cookie"] = f"{ACCESS_COOKIE}={token}"
    if origin:
        headers["origin"] = origin
    return headers
