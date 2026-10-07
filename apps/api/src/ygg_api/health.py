"""Liveness and readiness probes."""

import asyncio
import logging
from collections.abc import Awaitable
from typing import Literal

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel
from sqlalchemy import text

from ygg_api import __version__
from ygg_api.db import Session
from ygg_api.storage import Storage

READY_TIMEOUT_SECONDS = 3.0

router = APIRouter(prefix="/health", tags=["health"])
logger = logging.getLogger(__name__)

CheckStatus = Literal["ok", "unavailable"]


class Liveness(BaseModel):
    status: Literal["ok"]
    version: str


class Readiness(BaseModel):
    status: CheckStatus
    database: CheckStatus
    storage: CheckStatus


@router.get("")
async def live() -> Liveness:
    """The process is up. Says nothing about its dependencies."""
    return Liveness(status="ok", version=__version__)


@router.get(
    "/ready",
    responses={503: {"model": Readiness, "description": "A dependency is unavailable."}},
)
async def ready(request: Request, response: Response, session: Session) -> Readiness:
    """The database and object storage (the asset and export buckets) answer."""
    storage: Storage = request.app.state.storage
    exports: Storage = request.app.state.export_storage

    async def check(name: str, probe: Awaitable[object]) -> CheckStatus:
        try:
            async with asyncio.timeout(READY_TIMEOUT_SECONDS):
                await probe
        except Exception:
            logger.warning("Readiness check failed: %s", name, exc_info=True)
            return "unavailable"
        return "ok"

    database, storage_status = await asyncio.gather(
        check("database", session.execute(text("SELECT 1"))),
        check("storage", asyncio.gather(storage.ping(), exports.ping())),
    )
    healthy = database == "ok" and storage_status == "ok"
    if not healthy:
        response.status_code = 503
    return Readiness(
        status="ok" if healthy else "unavailable", database=database, storage=storage_status
    )
