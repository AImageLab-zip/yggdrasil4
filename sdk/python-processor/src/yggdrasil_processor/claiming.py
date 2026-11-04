"""Processors that collect their own registrations (``ygg-processor run --claim``;
specs/processor/api-v1.md §4.1, specs/ygg1 §6.6).

An installation runs one process per processor it offers in its catalog. Project admins'
browsers register that processor, with the keys the catalog names, when they publish a manifest
that adds it; nobody copies a token or a root to the machine. The process instead claims, every
``interval`` seconds, the registrations that name its keys: it signs a claim with its Ed25519 key
and the server hands it a token for each registration it does not hold yet. It keeps the tokens
in ``registrations.json`` in its state directory (owner-only), runs one :class:`Runner` per
registration, and stops the runner of a registration the server no longer lists (revoked).

No root comes with a claimed registration, so each runner trusts its project's log on first use
and pins it in ``<registration>.trust.json`` beside the tokens (``tofu``): the state directory
must survive restarts, or a restart would trust whatever log the server shows next.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import os
import stat
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx2

from .client import ApiError, Backoff
from .crypto import ProcessorClaim, sign_processor_claim
from .keys import ProcessorKeys
from .runner import Runner
from .trust import TrustError

__all__ = ["Claimer", "Registration", "origin_of"]

log = logging.getLogger("yggdrasil_processor")

REGISTRATIONS = "registrations.json"


def origin_of(url: str) -> str:
    """The origin a claim names: the API URL's scheme, host and port, lowercase."""
    parts = urlsplit(url)
    return f"{parts.scheme.lower()}://{parts.netloc.lower()}"


@dataclass(frozen=True)
class Registration:
    processor: str
    project: str
    token: str


class Claimer:
    """Claims the registrations of one key pair and runs each with ``make_runner``."""

    def __init__(
        self,
        *,
        api: httpx2.AsyncClient,
        url: str,
        keys: ProcessorKeys,
        state: Path,
        make_runner: Callable[[Registration, Path], Runner],
        interval: float = 60.0,
    ) -> None:
        self.api = api
        self.origin = origin_of(url)
        self.keys = keys
        self.state = state
        self.make_runner = make_runner
        self.interval = interval
        self._stopping = asyncio.Event()
        self._last_time = 0
        self.runners: dict[str, tuple[Runner, asyncio.Task[None]]] = {}

    # --- The tokens on disk ------------------------------------------------------------------

    @property
    def path(self) -> Path:
        return self.state / REGISTRATIONS

    def load(self) -> dict[str, Registration]:
        try:
            document = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        return {
            key: Registration(key, str(value["project"]), str(value["token"]))
            for key, value in document.items()
        }

    def save(self, registrations: dict[str, Registration]) -> None:
        """Writes the tokens, readable and writable by the owner only, replacing the file."""
        document = {
            r.processor: {"project": r.project, "token": r.token} for r in registrations.values()
        }
        partial = self.path.with_suffix(".partial")
        fd = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, stat.S_IRUSR | stat.S_IWUSR)
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            json.dump(document, out, indent=2)
            out.write("\n")
        partial.replace(self.path)

    # --- Claims ------------------------------------------------------------------------------

    def _claim(self, known: list[str]) -> dict[str, Any]:
        # Each claim must be later than the last one the server accepted for these keys.
        now = max(time.time_ns() // 1_000_000, self._last_time + 1)
        self._last_time = now
        claim = ProcessorClaim(self.origin, self.keys.x25519, self.keys.ed25519, now)
        data, signature = sign_processor_claim(self.keys.ed25519_seed, claim)
        return {
            "claim": base64.b64encode(data).decode("ascii"),
            "signature": base64.b64encode(signature).decode("ascii"),
            "known": known,
        }

    async def claim(self) -> tuple[list[Registration], list[str]]:
        """New registrations with their tokens, and every active registration's ID."""
        known = sorted(self.load())
        response = await self.api.post("/v1/processors/claims", json=self._claim(known))
        try:
            body = response.json()
        except ValueError:
            body = None
        if response.status_code != 200 or not isinstance(body, dict):
            raise ApiError(response.status_code, body, "claiming registrations")
        new = [
            Registration(str(r["processor"]), str(r["project"]), str(r["token"]))
            for r in body.get("registrations", [])
        ]
        return new, [str(active) for active in body.get("active", [])]

    async def collect(self) -> dict[str, Registration]:
        """Claims once and keeps the new tokens; returns every active registration held."""
        new, active = await self.claim()
        registrations = self.load()
        for registration in new:
            registrations[registration.processor] = registration
            log.info(
                "registration %s claimed (project %s)", registration.processor, registration.project
            )
        for gone in set(registrations) - set(active):
            log.info("registration %s was revoked", gone)
            del registrations[gone]
        self.save(registrations)
        return registrations

    async def sync(self) -> None:
        """Claims once, starts the runners of new registrations and stops revoked ones."""
        registrations = await self.collect()
        for processor in set(self.runners) - set(registrations):
            self._stop_runner(processor)
        for registration in registrations.values():
            if registration.processor not in self.runners:
                self._start_runner(registration)

    def _start_runner(self, registration: Registration) -> None:
        runner = self.make_runner(registration, self.state / f"{registration.processor}.trust.json")
        task = asyncio.ensure_future(self._run(registration, runner))
        self.runners[registration.processor] = (runner, task)

    def _stop_runner(self, processor: str) -> None:
        runner, task = self.runners.pop(processor)
        runner.stop()
        task.cancel()

    async def _run(self, registration: Registration, runner: Runner) -> None:
        """One registration's runner. Its failure is logged and ends only that registration: a
        refused log (``TrustError``) stays stopped until the process restarts, a lost token
        is dropped so the next claim collects a new one."""
        try:
            await runner.run()
        except asyncio.CancelledError:
            raise
        except TrustError as error:
            log.error("registration %s: refusing to process: %s", registration.processor, error)
        except ApiError as error:
            log.error("registration %s stopped: %s", registration.processor, error)
            if error.status == 401:
                registrations = self.load()
                registrations.pop(registration.processor, None)
                self.save(registrations)
                self.runners.pop(registration.processor, None)
        except Exception:
            log.exception("registration %s stopped", registration.processor)

    # --- The loop ----------------------------------------------------------------------------

    def stop(self) -> None:
        """Stop claiming; every runner finishes its current jobs."""
        self._stopping.set()
        for runner, _ in self.runners.values():
            runner.stop()

    def check_state(self) -> None:
        if not self.state.is_dir() or not os.access(self.state, os.W_OK):
            raise TrustError(
                f"the state directory {self.state} is not writable: claimed registrations keep "
                "their tokens and pinned logs there (the Docker template's /state)"
            )

    async def run(self) -> None:
        """Claims every ``interval`` seconds until :meth:`stop`, then waits for the runners."""
        self.check_state()
        backoff = Backoff(initial=self.interval / 4, maximum=self.interval * 5)
        try:
            while not self._stopping.is_set():
                delay = self.interval
                try:
                    await self.sync()
                    backoff.reset()
                except (ApiError, httpx2.TransportError) as error:
                    delay = backoff.next()
                    log.warning("claiming failed (%s); retrying in %.0f s", error, delay)
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._stopping.wait(), delay)
        finally:
            tasks = [task for _, task in self.runners.values()]
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
