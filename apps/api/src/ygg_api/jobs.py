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

from ygg_api import db, telemetry
from ygg_api.logs import configure_logging
from ygg_api.settings import get_settings

# The worker imports these modules so their tasks are registered.
TASK_MODULES = [
    "ygg_api.annotations.sessions",
    "ygg_api.auth.otp",
    "ygg_api.auth.housekeeping",
    "ygg_api.auth.notices",
    "ygg_api.projects.notify",
    "ygg_api.projects.notices",
    "ygg_api.projects.demo",
    "ygg_api.projects.escrow",
    "ygg_api.processors.expiry",
    "ygg_api.processors.autorun",
    "ygg_api.exports.expiry",
    "ygg_api.exports.sweep",
    "ygg_api.exports.notify",
    "ygg_api.instance.purge",
    "ygg_api.instance.requests",
    "ygg_api.instance.notices",
    "ygg_api.instance.alerts",
    "ygg_api.instance.maintenance",
    "ygg_api.plugins.notify",
    "ygg_api.instance.legal",
    "ygg_api.instance.retention",
]

app = procrastinate.App(connector=procrastinate.PsycopgConnector(), import_paths=TASK_MODULES)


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


@asynccontextmanager
async def session() -> AsyncIterator[AsyncSession]:
    """A database session for a running task, on the pool ``app`` is bound to."""
    connector = app.connector
    if not isinstance(connector, procrastinate.PsycopgConnector):
        raise TypeError("The job app is not bound to a psycopg pool")
    engine = db.create_engine(connector.pool)
    try:
        async with db.create_sessionmaker(engine)() as task_session:
            yield task_session
    finally:
        await engine.dispose()


async def defer(
    session: AsyncSession,
    task: Task[Any, Any, Any],
    *,
    delay_seconds: int | None = None,
    **kwargs: Any,
) -> int:
    """Enqueue ``task`` inside ``session``'s transaction. It runs only once that commits, and
    not before ``delay_seconds`` have passed when given."""
    connection = await db.driver_connection(session)
    if delay_seconds is None:
        return await task.configure(connection=connection).defer_async(**kwargs)
    return await task.configure(
        connection=connection, schedule_in={"seconds": delay_seconds}
    ).defer_async(**kwargs)


async def _run_worker() -> None:
    async with db.open_database(get_settings()) as pool, open_jobs(pool) as bound:
        await bound.run_worker_async(worker_middleware=[telemetry.job_middleware])


def main() -> None:
    """``ygg-worker``: run jobs until SIGINT or SIGTERM."""
    configure_logging(get_settings().log_level)
    telemetry.configure(get_settings(), "ygg-worker")
    logging.getLogger(__name__).info("Worker starting")
    asyncio.run(_run_worker())
