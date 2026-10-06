"""HTTP hardening that holds without a reverse proxy in front (WP-37).

- **Request size:** a body larger than ``max_request_bytes`` is refused with 413
  ``content-too-large``, from its ``Content-Length`` before anything is read, or as soon as a
  streamed (chunked) body passes the limit. Bulk bytes never pass through the API (presigned
  URLs, architecture §8), so legitimate bodies are small: metadata, signed records, sealed
  payloads, job logs.
- **Response headers:** API answers are never stored by browsers or shared caches
  (``Cache-Control: no-store`` unless a route set its own) and never sniffed
  (``X-Content-Type-Options: nosniff``). Caddy adds the site-wide headers in production
  (architecture §17); these hold for any deployment.
"""

from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ygg_api.errors import problem_response

SLUG = "content-too-large"


class HardeningMiddleware:
    def __init__(self, app: ASGIApp, *, max_request_bytes: int) -> None:
        self.app = app
        self.max = max_request_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        length = next((v for k, v in scope["headers"] if k == b"content-length"), None)
        if length is not None and (not length.isdigit() or int(length) > self.max):
            await self._refuse(scope, receive, send)
            return

        received = 0

        async def counted() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max:
                    # An HTTPException, which FastAPI lets through its body parsing; the app's
                    # handler answers it as a problem (`content-too-large`).
                    raise HTTPException(413, self._detail())
            return message

        async def with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.setdefault("cache-control", "no-store")
                headers.setdefault("x-content-type-options", "nosniff")
            await send(message)

        await self.app(scope, counted, with_headers)

    def _detail(self) -> str:
        return f"Request bodies are limited to {self.max} bytes."

    async def _refuse(self, scope: Scope, receive: Receive, send: Send) -> None:
        response = problem_response(
            413, SLUG, detail=self._detail(), headers={"Cache-Control": "no-store"}
        )
        await response(scope, receive, send)
