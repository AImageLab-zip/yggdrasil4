from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ygg_api import jobs

runs: list[str] = []


@jobs.app.task(name="tests.record_run")
async def record_run(marker: str) -> None:
    runs.append(marker)


async def test_job_enqueued_in_a_rolled_back_transaction_never_runs(app: FastAPI) -> None:
    sessionmaker: async_sessionmaker[AsyncSession] = app.state.sessionmaker
    runs.clear()

    async with sessionmaker() as session:
        await jobs.defer(session, record_run, marker="rolled back")
        await session.rollback()
    async with sessionmaker() as session:
        await jobs.defer(session, record_run, marker="committed")
        await session.commit()

    async with sessionmaker() as session:
        queued = await session.scalar(text("SELECT count(*) FROM procrastinate_jobs"))
    assert queued == 1

    await jobs.app.run_worker_async(wait=False, install_signal_handlers=False, listen_notify=False)
    assert runs == ["committed"]
