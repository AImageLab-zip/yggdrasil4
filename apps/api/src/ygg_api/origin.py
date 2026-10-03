"""Cross-site request forgery defence: unsafe methods need an allowed ``Origin``.

Browsers send ``Origin`` on every non-GET request, so a state-changing request whose
``Origin`` is missing or not one of the web app's origins did not come from the web app.
SameSite=Strict cookies are the first line; this check is the second.
"""

from collections.abc import Iterable

from starlette.types import ASGIApp, Receive, Scope, Send

from ygg_api.errors import problem_response

SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


class OriginCheckMiddleware:
    def __init__(self, app: ASGIApp, *, allowed_origins: Iterable[str]) -> None:
        self.app = app
        self.allowed = frozenset(origin.rstrip("/") for origin in allowed_origins)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["method"] not in SAFE_METHODS:
            headers = scope["headers"]
            origin = next((v.decode("latin-1") for k, v in headers if k == b"origin"), None)
            if origin not in self.allowed:
                response = problem_response(
                    403,
                    "origin-not-allowed",
                    detail="State-changing requests must come from the web app's origin.",
                )
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)
