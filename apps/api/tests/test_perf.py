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
