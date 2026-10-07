"""Retention of tombstones and handled project requests (ygg_api.instance.retention)."""

import uuid
from datetime import UTC, datetime, timedelta

import httpx2
from fastapi import FastAPI
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import Lab, lab  # noqa: F401
from test_data import (
    _bucket_configured,  # noqa: F401 (a session fixture)
    data,  # noqa: F401 (a fixture)
)

from ygg_api.annotations.models import Annotation, AnnotationRevision
from ygg_api.audit import AuditEvent
from ygg_api.data.models import Asset, Patient, Series, Study
from ygg_api.instance import retention
from ygg_api.instance.models import (
    EthicsStatus,
    ProjectRequest,
    RequestStatus,
    Support,
)
from ygg_api.settings import Settings

DAYS = 30


async def count(
    sessionmaker: async_sessionmaker[AsyncSession], model: type, **where: object
) -> int:
    async with sessionmaker() as db:
        query = select(func.count()).select_from(model)
        for name, value in where.items():
            query = query.where(getattr(model, name) == value)
        return int(await db.scalar(query) or 0)


async def test_tombstones_go_after_the_period_and_old_syncs_start_over(
    lab: Lab,  # noqa: F811
    app: FastAPI,
    settings: Settings,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    deleted = await lab.tree()
    kept = await lab.tree()
    recent = await lab.tree()
    for tree in (deleted, kept, recent):
        await lab.asset(tree.series[0])
        await lab.annotate(lab.annotator.http, "grade", "patient", tree.patient)
    for tree in (deleted, recent):
        response = await lab.admin.delete(f"{lab.url}/patients/{tree.patient}")
        assert response.status_code == 204, response.text

    # The first deletion is older than the period and its objects are purged; the other is not.
    long_ago = datetime.now(UTC) - timedelta(days=DAYS + 1)
    async with sessionmaker() as db:
        patient = uuid.UUID(deleted.patient)
        studies = select(Study.id).where(Study.patient_id == patient)
        series = select(Series.id).where(Series.study_id.in_(studies))
        for model, where in (
            (Patient, Patient.id == patient),
            (Study, Study.patient_id == patient),
            (Series, Series.study_id.in_(studies)),
            (Asset, Asset.series_id.in_(series)),
            (Annotation, Annotation.patient_id == patient),
        ):
            await db.execute(update(model).where(where).values(deleted_at=long_ago))
        await db.execute(
            update(Asset).where(Asset.deleted_at.is_not(None)).values(purged_at=long_ago)
        )
        await db.commit()

    unset = settings.model_copy(update={"tombstone_retention_days": None})
    async with sessionmaker() as db:
        assert await retention.apply_retention(db, unset) == retention.Purged()
    # The default period (90 days, WP-54) keeps a deletion a month old.
    assert settings.tombstone_retention_days == 90
    async with sessionmaker() as db:
        assert await retention.apply_retention(db, settings) == retention.Purged()

    period = settings.model_copy(update={"tombstone_retention_days": DAYS})
    async with sessionmaker() as db:
        purged = await retention.apply_retention(db, period)
    assert purged == retention.Purged(
        annotations=1,
        assets=1,
        series=len(deleted.series),
        studies=len(deleted.studies),
        patients=1,
    )
    assert await count(sessionmaker, Patient, id=uuid.UUID(deleted.patient)) == 0
    assert await count(sessionmaker, Patient, id=uuid.UUID(kept.patient)) == 1
    assert await count(sessionmaker, Patient, id=uuid.UUID(recent.patient)) == 1
    # Revisions went with their annotation.
    assert await count(sessionmaker, AnnotationRevision) == 2
    async with sessionmaker() as db:
        assert await retention.apply_retention(db, period) == retention.Purged()

    # Lists refuse an updatedSince before the horizon while a period is set.
    old = (datetime.now(UTC) - timedelta(days=DAYS)).isoformat()
    fresh = (datetime.now(UTC) - timedelta(days=DAYS - 2)).isoformat()
    previous = app.state.settings
    app.state.settings = period
    try:
        for kind in ("patients", "studies", "series", "assets", "annotations"):
            expired: httpx2.Response = await lab.admin.get(
                f"{lab.url}/{kind}", params={"updatedSince": old}
            )
            assert expired.status_code == 410, (kind, expired.text)
            assert expired.json()["type"] == "urn:ygg:problem:sync-expired"
            synced = await lab.admin.get(f"{lab.url}/{kind}", params={"updatedSince": fresh})
            assert synced.status_code == 200, (kind, synced.text)
        listed = await lab.admin.get(f"{lab.url}/patients", params={"updatedSince": fresh})
        ids = {row["id"] for row in listed.json()["items"]}
        assert {kept.patient, recent.patient} <= ids
        assert deleted.patient not in ids
    finally:
        app.state.settings = previous
    assert (
        await lab.admin.get(f"{lab.url}/patients", params={"updatedSince": old})
    ).status_code == 200


def request_row(status: RequestStatus, handled_at: datetime | None) -> ProjectRequest:
    return ProjectRequest(
        email=f"r-{uuid.uuid4().hex[:8]}@example.org",
        requester_name="Ada",
        institution="E2E",
        project_title="Study",
        summary="Synthetic.",
        modalities=["CT"],
        data_volume="10",
        annotators=1,
        ethics=EthicsStatus.PENDING,
        duration="1 year",
        support=Support.HOSTED,
        status=status,
        handled_at=handled_at,
    )


async def test_handled_requests_go_after_the_period(
    settings: Settings, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    now = datetime.now(UTC)
    old = now - timedelta(days=400)
    rows = {
        "approved-old": request_row(RequestStatus.APPROVED, old),
        "declined-old": request_row(RequestStatus.DECLINED, old),
        "declined-new": request_row(RequestStatus.DECLINED, now - timedelta(days=10)),
        "pending-old": request_row(RequestStatus.PENDING, None),
        "asked-old": request_row(RequestStatus.DETAILS_REQUESTED, old),
    }
    async with sessionmaker() as db:
        db.add_all(rows.values())
        await db.commit()
        ids = {name: row.id for name, row in rows.items()}

    # The default period (WP-54).
    assert settings.project_request_retention_days == 365
    async with sessionmaker() as db:
        assert await retention.apply_retention(db, settings) == retention.Purged(requests=2)
    async with sessionmaker() as db:
        left = set(await db.scalars(select(ProjectRequest.id)))
        events = list(
            await db.scalars(
                select(AuditEvent.object_id).where(AuditEvent.action == "project-request.purge")
            )
        )
    assert left == {ids["declined-new"], ids["pending-old"], ids["asked-old"]}
    assert set(events) == {ids["approved-old"], ids["declined-old"]}
    assert len(events) == 2
