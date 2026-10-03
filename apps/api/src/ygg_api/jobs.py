"""Background jobs (Procrastinate) on the shared psycopg pool.

Tasks are declared on the module-level ``app`` (``@app.task``). Enqueue them with ``defer`` so
the job row is written in the caller's transaction: a job whose transaction rolls back never
exists, so it never runs.
"""

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import procrastinate
from procrastinate.tasks import Task
from psycopg_pool import AsyncConnectionPool
from sqlalchemy.ext.asyncio import AsyncSession

from ygg_api import db
from ygg_api.logs import configure_logging
from ygg_api.settings import get_settings

app = procrastinate.App(connector=procrastinate.PsycopgConnector())


@asynccontextmanager
async def open_jobs(pool: AsyncConnectionPool) -> AsyncIterator[procrastinate.App]:
    """Bind ``app`` to ``pool`` for the lifetime of the block.

    A fresh connector per block means a closed pool is never reused.
    """
    with app.replace_connector(procrastinate.PsycopgConnector()) as bound:
        await bound.open_async(pool)
        try:
            yield bound
        finally:
            await bound.close_async()


async def defer(session: AsyncSession, task: Task[Any, Any, Any], **kwargs: Any) -> int:
    """Enqueue ``task`` inside ``session``'s transaction. It runs only once that commits."""
    connection = await db.driver_connection(session)
    return await task.configure(connection=connection).defer_async(**kwargs)


async def _run_worker() -> None:
    async with db.open_database(get_settings()) as pool, open_jobs(pool) as bound:
        await bound.run_worker_async()


def main() -> None:
    """``ygg-worker``: run jobs until SIGINT or SIGTERM."""
    configure_logging(get_settings().log_level)
    logging.getLogger(__name__).info("Worker starting")
    asyncio.run(_run_worker())
