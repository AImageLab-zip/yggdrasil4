"""Index scale (WP-37 performance pass): listing a project's rows when it holds many.

Skipped unless ``YGG_PERF=1``. It fills a project with 100,000 patients (plus a study and a
series for a tenth of them) directly in the database, then lists them through the API the way
the web app syncs its index: pages of 1,000 in ``(updated_at, id)`` order, first in full, then
from ``updatedSince``. It prints the timings and checks that each list uses the
``(project_id, updated_at, id)`` index rather than a sort.

    YGG_PERF=1 uv run pytest apps/api/tests/test_perf.py -s
"""

import os
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_data import (
    Data,
    _bucket_configured,  # noqa: F401 (a session fixture)
    data,  # noqa: F401 (a fixture)
)

pytestmark = pytest.mark.skipif(os.environ.get("YGG_PERF") != "1", reason="set YGG_PERF=1")

PATIENTS = 100_000
PAGE = 1000

FILL = """
INSERT INTO patients (id, project_id, site_id, enc_meta, epoch, key_mode, completion,
                      created_at, updated_at)
SELECT gen_random_uuid(), :project, :site, gen_random_bytes(160), 1, 'derived', '{}'::jsonb,
       now() - make_interval(secs => n), now() - make_interval(secs => n)
FROM generate_series(1, :count) AS n
"""


async def list_all(project: Data, kind: str, since: str | None = None) -> tuple[int, float]:
    started = time.perf_counter()
    rows = 0
    cursor: str | None = None
    while True:
        params: dict[str, str | int] = {"limit": PAGE}
        if cursor:
            params["cursor"] = cursor
        if since:
            params["updatedSince"] = since
        response = await project.admin.get(f"{project.url}/{kind}", params=params)
        assert response.status_code == 200, response.text
        body = response.json()
        rows += len(body["items"])
        cursor = body["next"]
        if not cursor:
            return rows, time.perf_counter() - started


async def test_index_lists_scale(
    data: Data,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    project = uuid.UUID(data.url.rsplit("/", 1)[1])
    async with sessionmaker() as db:
        await db.execute(text("CREATE EXTENSION IF NOT EXISTS pgcrypto"))
        started = time.perf_counter()
        await db.execute(
            text(FILL), {"project": project, "site": uuid.UUID(data.sites[0]), "count": PATIENTS}
        )
        await db.commit()
        await db.execute(text("ANALYZE patients"))
        await db.commit()
        filled = time.perf_counter() - started

    rows, full = await list_all(data, "patients")
    assert rows == PATIENTS
    # Inside the sync horizon (90-day tombstone retention by default, WP-54).
    since = (datetime.now(UTC) - timedelta(days=30)).isoformat()
    synced, incremental = await list_all(data, "patients", since)
    assert synced == PATIENTS

    async with sessionmaker() as db:
        plan = "\n".join(
            row[0]
            for row in await db.execute(
                text(
                    "EXPLAIN SELECT * FROM patients WHERE project_id = :p AND deleted_at IS NULL "
                    "ORDER BY updated_at, id LIMIT 1001"
                ),
                {"p": project},
            )
        )
    print(
        f"\nfill {PATIENTS} rows: {filled:.1f} s; list all in pages of {PAGE}: {full:.1f} s "
        f"({PATIENTS / full:.0f} rows/s); with updatedSince: {incremental:.1f} s\n{plan}"
    )
    assert "ix_patients_project_id_updated_at_id" in plan
    assert "Sort" not in plan.split("\n")[0]


# --- The console's projects table (WP-75) ------------------------------------------------------

PROJECTS = 1000
PATIENTS_EACH = 100
EVENTS_EACH = 50
FIRST_PAGE_BOUND = 1.0
"""Seconds the projects table's first page (50 rows, by title or by a usage figure) may take."""

FILL_PROJECTS = """
WITH made AS (
    INSERT INTO projects (id, slug, title, summary, status, quota_storage_bytes, quota_members,
                          quota_processors, epoch, creator_id, created_at, updated_at)
    SELECT gen_random_uuid(), 'perf-' || n, 'Perf project ' || n, '', 'active', 107374182400,
           50, 5, 1, :creator, now(), now()
    FROM generate_series(1, :count) AS n
    RETURNING id
)
INSERT INTO sites (id, project_id, name, created_at, updated_at)
SELECT gen_random_uuid(), id, 'Main', now(), now() FROM made
"""

FILL_ROWS = """
INSERT INTO memberships (project_id, user_id, role, state, can_upload, reviewer,
                         can_run_processors, created_at, updated_at)
SELECT p.id, :creator, 'admin', 'active', true, true, true, now(), now()
FROM projects p WHERE p.slug LIKE 'perf-%';
INSERT INTO patients (id, project_id, site_id, enc_meta, epoch, key_mode, completion,
                      created_at, updated_at)
SELECT gen_random_uuid(), s.project_id, s.id, gen_random_bytes(160), 1, 'derived', '{}'::jsonb,
       now(), now()
FROM sites s JOIN projects p ON p.id = s.project_id AND p.slug LIKE 'perf-%',
     generate_series(1, :patients);
INSERT INTO audit_events (id, project_id, seq, actor_id, action, object_id, occurred_at,
                          prev_hash, hash)
SELECT gen_random_uuid(), p.id, n, :creator, 'project.declare', p.id,
       now() - make_interval(mins => n), gen_random_bytes(32), gen_random_bytes(32)
FROM projects p, generate_series(1, :events) AS n WHERE p.slug LIKE 'perf-%';
"""


async def test_console_projects_table_scale(
    data: Data,  # noqa: F811
    superadmin: Any,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    project = uuid.UUID(data.url.rsplit("/", 1)[1])
    async with sessionmaker() as db:
        await db.execute(text("CREATE EXTENSION IF NOT EXISTS pgcrypto"))
        creator = await db.scalar(
            text("SELECT creator_id FROM projects WHERE id = :p"), {"p": project}
        )
        await db.execute(text(FILL_PROJECTS), {"creator": creator, "count": PROJECTS})
        for statement in FILL_ROWS.strip().split(";\n"):
            await db.execute(
                text(statement),
                {"creator": creator, "patients": PATIENTS_EACH, "events": EVENTS_EACH},
            )
        await db.commit()
        for table in ("projects", "sites", "memberships", "patients", "audit_events"):
            await db.execute(text(f"ANALYZE {table}"))
        await db.commit()

    timings: dict[str, float] = {}
    for sort in ("title", "storage", "patients", "lastActivity"):
        started = time.perf_counter()
        response = await superadmin.get(
            "/v1/admin/projects", params={"sort": sort, "order": "desc", "limit": 50}
        )
        timings[sort] = time.perf_counter() - started
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["total"] == PROJECTS + 1 and len(body["items"]) == 50
    perf = next(i for i in body["items"] if i["slug"].startswith("perf-"))
    assert perf["usage"]["patients"] == PATIENTS_EACH
    print(
        f"\nprojects table, {PROJECTS} projects, first page of 50: "
        + ", ".join(f"by {sort} {seconds * 1000:.0f} ms" for sort, seconds in timings.items())
    )
    assert max(timings.values()) < FIRST_PAGE_BOUND
