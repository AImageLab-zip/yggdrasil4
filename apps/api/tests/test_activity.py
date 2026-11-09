import os
import uuid
from contextlib import AsyncExitStack
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
from conftest import ClientFactory, SignIn, create_user
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import Lab, lab  # noqa: F401
from test_data import (
    _bucket_configured,  # noqa: F401 (a session fixture)
    asset_body,
    container_length,
    data,  # noqa: F401 (a fixture)
)
from test_exports import Bench as ExportBench
from test_processors import Bench, bench  # noqa: F401

from ygg_api.annotations.models import AnnotationSession
from ygg_api.auth.housekeeping import cleanup
from ygg_api.auth.models import AccountTier, ActivityHour
from ygg_api.auth.models import Session as SessionRow


def this_hour() -> datetime:
    return datetime.now(UTC).replace(minute=0, second=0, microsecond=0)


async def activity(superadmin: httpx2.AsyncClient) -> dict[str, Any]:
    response = await superadmin.get("/v1/admin/activity")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


async def hours_of(
    sessionmaker: async_sessionmaker[AsyncSession], user_id: uuid.UUID
) -> list[datetime]:
    async with sessionmaker() as db:
        return list(
            await db.scalars(select(ActivityHour.hour).where(ActivityHour.user_id == user_id))
        )


async def test_sign_in_and_refresh_record_the_hour_once(
    sign_in: SignIn, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    http, body = await sign_in()
    user_id = uuid.UUID(body["user"]["id"])
    assert await hours_of(sessionmaker, user_id) == [this_hour()]
    for _ in range(2):
        assert (await http.post("/v1/auth/refresh")).status_code == 204
    hours = await hours_of(sessionmaker, user_id)
    # Unless the clock just crossed the hour, still the one row.
    assert hours[-1] == this_hour() and len(hours) <= 2


async def test_online_users_and_hours(
    superadmin: httpx2.AsyncClient,
    sign_in: SignIn,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    _, active = await sign_in(given_name="Ada", family_name="Lovelace")
    _, visitor = await sign_in(tier=AccountTier.DEMO)
    _, idle = await sign_in()
    _, revoked = await sign_in()
    ids = {
        name: uuid.UUID(b["user"]["id"])
        for name, b in (
            ("active", active),
            ("visitor", visitor),
            ("idle", idle),
            ("revoked", revoked),
        )
    }
    now = datetime.now(UTC)
    async with sessionmaker() as db:
        await db.execute(
            update(SessionRow)
            .where(SessionRow.user_id == ids["idle"])
            .values(last_seen_at=now - timedelta(minutes=20))
        )
        await db.execute(
            update(SessionRow).where(SessionRow.user_id == ids["revoked"]).values(revoked_at=now)
        )
        await db.execute(
            update(SessionRow)
            .where(SessionRow.user_id == ids["visitor"])
            .values(last_seen_at=now - timedelta(minutes=5))
        )
        # Two earlier hours, one of them past the retention.
        earlier = this_hour() - timedelta(days=3)
        db.add_all(
            [
                ActivityHour(hour=earlier, user_id=ids["idle"]),
                ActivityHour(hour=earlier, user_id=ids["active"]),
                ActivityHour(hour=this_hour() - timedelta(days=60), user_id=ids["idle"]),
            ]
        )
        await db.commit()

    body = await activity(superadmin)
    online = {u["userId"]: u for u in body["online"]}
    assert str(ids["idle"]) not in online and str(ids["revoked"]) not in online
    assert online[str(ids["active"])]["displayName"] == "Ada Lovelace"
    assert (online[str(ids["active"])]["demo"], online[str(ids["visitor"])]["demo"]) == (
        False,
        True,
    )
    assert online[str(ids["visitor"])]["displayName"] is None
    seen = [u["lastSeenAt"] for u in body["online"]]
    assert seen == sorted(seen, reverse=True)
    assert body["online"][-1]["userId"] == str(ids["visitor"])

    hours = [(datetime.fromisoformat(h["hour"]), h["users"]) for h in body["hours"]]
    # The five sign-ins (the superadmin's too) in this hour; the 60-day-old one is left out.
    assert hours == [(earlier, 2), (this_hour(), 5)]


async def test_cleanup_purges_old_activity_hours(
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    user = await create_user(sessionmaker, "hours@example.org")
    old, recent = this_hour() - timedelta(days=57), this_hour() - timedelta(days=55)
    async with sessionmaker() as db:
        db.add_all([ActivityHour(hour=h, user_id=user.id) for h in (old, recent)])
        await db.commit()
    await cleanup.func(timestamp=0)
    assert await hours_of(sessionmaker, user.id) == [recent]


async def test_in_progress_counts_uploads_jobs_sessions_and_tasks(
    bench: Bench,  # noqa: F811
    superadmin: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    empty = (await activity(superadmin))["inProgress"]
    assert empty == {
        "uploads": 0,
        "uploaders": 0,
        "exports": 0,
        "processorJobs": 0,
        "annotationSessions": 0,
        "backgroundJobs": 0,
    }

    team = bench.lab
    series, assets = await bench.series_with_assets(1)
    proc = await bench.register()
    await bench.queued(proc, [series], [series, *assets])
    assert await proc.claim() is not None
    for member in (team.annotator, team.other, team.annotator):
        pending = asset_body(series, os.urandom(container_length(100)), role="derived")
        slots = await member.http.post(f"{team.url}/assets", json={"assets": [pending]})
        assert slots.status_code == 201, slots.text
    project_id = bench.ring.setup.id
    now = datetime.now(UTC)
    async with sessionmaker() as db:
        db.add_all(
            [
                AnnotationSession(
                    id=uuid.uuid7(),
                    project_id=project_id,
                    user_id=team.annotator.id,
                    started_at=now,
                    last_seen_at=now,
                ),
                # Not seen for an hour: about to end idle, not counted.
                AnnotationSession(
                    id=uuid.uuid7(),
                    project_id=project_id,
                    user_id=team.other.id,
                    started_at=now - timedelta(hours=1),
                    last_seen_at=now - timedelta(hours=1),
                ),
            ]
        )
        await db.execute(
            text(
                "INSERT INTO procrastinate_jobs (queue_name, task_name, status)"
                " VALUES ('default', 'test.running', 'doing')"
            )
        )
        await db.commit()

    counts = (await activity(superadmin))["inProgress"]
    assert counts == {
        "uploads": 3,
        "uploaders": 2,
        "exports": 0,
        "processorJobs": 1,
        "annotationSessions": 1,
        "backgroundJobs": 1,
    }


async def test_in_progress_counts_exports(
    lab: Lab,  # noqa: F811
    make_client: ClientFactory,
    superadmin: httpx2.AsyncClient,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    async with AsyncExitStack() as stack:
        exports = ExportBench(lab, make_client, sessionmaker, stack)
        worker = await exports.register()
        await exports.queued(worker)
        assert (await activity(superadmin))["inProgress"]["exports"] == 0
        assert await worker.claim_export() is not None
        assert (await activity(superadmin))["inProgress"]["exports"] == 1
