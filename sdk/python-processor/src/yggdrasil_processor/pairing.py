"""Pairing with a project by a short code (``ygg-processor pair``, ``ygg-export-worker pair``;
specs/processor/api-v1.md §4.2).

A project admin makes a code for a processor or export worker that another institution runs and
reads it to its operator. The program sends the code with its descriptor file's exact bytes and
both public keys, then waits: the admin's browser registers it from what it sent (the usual
signed registration) and adds the project's root, and the program collects its registration ID,
a token and that root with claims signed by its Ed25519 key (specs/ygg1 §6.6). Nobody copies a
descriptor, a key, a token or a root by hand.

The root arrives through the server, so it is as trustworthy as the server while pairing: an
operator who has the root from the admin passes it (``--root``) and a pairing that hands over
another is refused. The caller then checks the project's log against the root before it keeps
the token, as ``check`` does.
"""

from __future__ import annotations

import asyncio
import base64
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import httpx2

from .claiming import origin_of
from .client import ApiError
from .crypto import ProcessorClaim, sign_processor_claim
from .keys import ProcessorKeys
from .trust import TrustError

__all__ = ["Paired", "Pairing", "normalize", "pair"]

log = logging.getLogger("yggdrasil_processor")

INTERVAL = 3.0
"""Seconds between two collection attempts while the admin has not registered it."""


@dataclass(frozen=True)
class Pairing:
    """A code the server accepted."""

    id: str
    project: str
    expires_at: str


@dataclass(frozen=True)
class Paired:
    """What a pairing hands over once the admin registered the program."""

    processor: str
    """The registration ID (``--processor``)."""
    project: str
    token: str
    root: bytes
    """The project's root (``--root``)."""


def normalize(code: str) -> str:
    """A code as the server compares it: capitals, without dashes or spaces."""
    return "".join(ch for ch in code.upper() if ch.isalnum())


def _body(response: httpx2.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


async def redeem(
    http: httpx2.AsyncClient, code: str, kind: str, keys: ProcessorKeys, descriptor: bytes
) -> Pairing:
    """Sends the code with the descriptor's exact bytes and the public keys."""
    response = await http.post(
        "/v1/processors/pairings/redeem",
        json={
            "code": code,
            "kind": kind,
            "descriptorBytes": base64.b64encode(descriptor).decode("ascii"),
            "publicKeys": keys.public_keys(),
        },
    )
    body = _body(response)
    if response.status_code != 200 or not isinstance(body, dict):
        raise ApiError(response.status_code, body, "entering the pairing code")
    return Pairing(str(body["pairing"]), str(body["project"]), str(body["expiresAt"]))


class _Claims:
    """Fresh claims, each later than the one before (the server accepts none twice)."""

    def __init__(self, url: str, keys: ProcessorKeys) -> None:
        self.origin = origin_of(url)
        self.keys = keys
        self.last = 0

    def next(self) -> dict[str, str]:
        now = max(time.time_ns() // 1_000_000, self.last + 1)
        self.last = now
        claim = ProcessorClaim(self.origin, self.keys.x25519, self.keys.ed25519, now)
        data, signature = sign_processor_claim(self.keys.ed25519_seed, claim)
        return {
            "claim": base64.b64encode(data).decode("ascii"),
            "signature": base64.b64encode(signature).decode("ascii"),
        }


async def collect(
    http: httpx2.AsyncClient,
    url: str,
    pairing: Pairing,
    keys: ProcessorKeys,
    *,
    interval: float | None = None,
    sleep: Callable[[float], Any] | None = None,
) -> Paired:
    """Collects the registration once the admin made it, asking every ``interval`` seconds
    (``INTERVAL``) until the pairing ends."""
    claims = _Claims(url, keys)
    while True:
        response = await http.post(
            f"/v1/processors/pairings/{pairing.id}/collect", json=claims.next()
        )
        body = _body(response)
        if response.status_code != 200 or not isinstance(body, dict):
            raise ApiError(response.status_code, body, "waiting for the project admin")
        if body.get("status") == "connected":
            root = base64.b64decode(body["root"])
            return Paired(str(body["processor"]), str(body["project"]), str(body["token"]), root)
        await (sleep or asyncio.sleep)(INTERVAL if interval is None else interval)


async def pair(
    http: httpx2.AsyncClient,
    url: str,
    code: str,
    kind: str,
    keys: ProcessorKeys,
    descriptor: bytes,
    *,
    root: bytes | None = None,
    interval: float | None = None,
    on_redeemed: Callable[[Pairing], None] | None = None,
    sleep: Callable[[float], Any] | None = None,
) -> Paired:
    """Enters ``code`` and waits for the registration. With ``root`` (the operator's own copy
    from the admin), a pairing that hands over another root is refused (``TrustError``)."""
    pairing = await redeem(http, code, kind, keys, descriptor)
    if on_redeemed is not None:
        on_redeemed(pairing)
    paired = await collect(http, url, pairing, keys, interval=interval, sleep=sleep)
    if root is not None and paired.root != root:
        raise TrustError(
            f"the pairing handed over root {paired.root.hex()}, not the configured root "
            f"{root.hex()}: this is not the project you were told about"
        )
    return paired


def problem_hint(error: ApiError) -> str | None:
    """A plain sentence for the refusals an operator can act on."""
    return {
        "invalid-code": "the code is wrong, used or expired: ask the project admin for a new one",
        "wrong-kind": str(error.body.get("detail") or "this code is for another program"),
        "rate-limited": "too many wrong codes from here: wait, then ask for a new code",
        "descriptor-invalid": "the descriptor file does not pass validation",
        "not-found": "the pairing ended before the admin confirmed it: ask for a new code",
        "processor-revoked": "the admin revoked the registration",
    }.get(error.slug)
