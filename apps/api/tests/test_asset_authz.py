"""Who may delete a derived asset, and what keeps a referenced one alive (review finding
M7), against the compose Postgres and RustFS."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import Lab, lab  # noqa: F401
from test_data import (
    _bucket_configured,  # noqa: F401 (a session fixture)
    data,  # noqa: F401 (a fixture)
)
from test_projects import problem_type

from ygg_api.annotations.models import Annotation, AnnotationRevision
from ygg_api.data.models import Asset
from ygg_api.instance import purge, retention
from ygg_api.projects.models import Project


async def accepted_labelmap(lab: Lab) -> tuple[str, str, str]:  # noqa: F811
    """A series, the labelmap asset the annotator saved and the accepted annotation naming it."""
    tree = await lab.tree()
    series = tree.series[0]
    mask = await lab.asset(series, role="derived", http=lab.annotator.http)
    labelmap = await lab.annotate(
        lab.annotator.http, "mask", "series", series, assets=[mask], status="submitted"
    )
    accepted = await lab.status(lab.reviewer.http, labelmap, "accepted")
    assert accepted.json()["status"] == "accepted", accepted.text
    return series, mask, labelmap["id"]


async def test_a_derived_asset_an_annotation_references_cannot_be_deleted(lab: Lab) -> None:  # noqa: F811
    _, mask, annotation = await accepted_labelmap(lab)

    # Once, another annotator's DELETE answered 204 and the download then failed.
    for http in (lab.other.http, lab.annotator.http, lab.admin):
        response = await http.delete(f"{lab.url}/assets/{mask}")
        assert (response.status_code, problem_type(response)) == (409, "asset-in-use")

    fetched = (await lab.admin.get(f"{lab.url}/annotations/{annotation}")).json()
    assert (fetched["status"], fetched["assets"]) == ("accepted", [mask])
    downloads = await lab.other.http.post(f"{lab.url}/assets/downloads", json={"ids": [mask]})
    assert downloads.status_code == 200, downloads.text

    # Any revision of a live annotation counts, not only the current one.
    tree = await lab.tree()
    older = await lab.asset(tree.series[0], role="derived", http=lab.annotator.http)
    draft = await lab.annotate(lab.annotator.http, "mask", "series", tree.series[0], assets=[older])
    revised = await lab.revise(lab.annotator.http, draft, assets=[])
    assert revised.status_code == 201, revised.text
    response = await lab.annotator.http.delete(f"{lab.url}/assets/{older}")
    assert (response.status_code, problem_type(response)) == (409, "asset-in-use")
    # Once the annotation is deleted, its creator may delete it.
    deleted = await lab.annotator.http.delete(f"{lab.url}/annotations/{draft['id']}")
    assert deleted.status_code == 204, deleted.text
    assert (await lab.annotator.http.delete(f"{lab.url}/assets/{older}")).status_code == 204


async def test_only_its_creator_or_an_admin_deletes_a_derived_asset(lab: Lab) -> None:  # noqa: F811
    tree = await lab.tree()
    series = tree.series[0]
    first = await lab.asset(series, role="derived", http=lab.annotator.http)
    second = await lab.asset(series, role="derived", http=lab.annotator.http)

    stranger = await lab.other.http.delete(f"{lab.url}/assets/{first}")
    assert (stranger.status_code, problem_type(stranger)) == (403, "forbidden")
    reviewer = await lab.reviewer.http.delete(f"{lab.url}/assets/{first}")
    assert (reviewer.status_code, problem_type(reviewer)) == (403, "forbidden")
    assert (await lab.annotator.http.delete(f"{lab.url}/assets/{first}")).status_code == 204
    assert (await lab.admin.delete(f"{lab.url}/assets/{second}")).status_code == 204


async def test_retention_keeps_a_referenced_asset(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    _, mask, _ = await accepted_labelmap(lab)
    # A tombstone from before deletes were checked (or any other path): retention must not
    # delete the row a live revision names.
    long_ago = datetime.now(UTC) - timedelta(days=400)
    async with sessionmaker() as db:
        await db.execute(
            update(Asset)
            .where(Asset.id == uuid.UUID(mask))
            .values(deleted_at=long_ago, purged_at=long_ago)
        )
        await db.commit()
        await retention.purge_tombstones(db, datetime.now(UTC) - timedelta(days=30))
        await db.commit()
        assert await db.get(Asset, uuid.UUID(mask)) is not None


async def test_the_orphan_sweep_waits_for_a_revision_written_meanwhile(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    """Unconfirmed item 5 of the review: the sweep (no project lock) against a revision that
    names a derived asset older than a day, written while the sweep runs."""
    tree = await lab.tree()
    series = tree.series[0]
    mask = uuid.UUID(await lab.asset(series, role="derived", http=lab.annotator.http))
    labelmap = await lab.annotate(lab.annotator.http, "mask", "series", series, assets=[])
    async with sessionmaker() as db:
        await db.execute(
            update(Asset)
            .where(Asset.id == mask)
            .values(created_at=datetime.now(UTC) - timedelta(days=2))
        )
        await db.commit()

    # A writer holds the project lock, as the revision route does, and names the mask in a new
    # revision that it has not committed yet.
    async with sessionmaker() as writer:
        await writer.execute(
            select(Project.id).where(Project.id == lab.data.ring.setup.id).with_for_update()
        )
        first = await writer.get_one(AnnotationRevision, (uuid.UUID(labelmap["id"]), 1))
        writer.add(
            AnnotationRevision(
                annotation_id=first.annotation_id,
                revision=2,
                project_id=first.project_id,
                task_version=first.task_version,
                status=first.status,
                method=first.method,
                derived_from=[],
                assets=[mask],
                payload=first.payload,
                epoch=first.epoch,
                key_mode=first.key_mode,
            )
        )
        await writer.execute(
            update(Annotation).where(Annotation.id == first.annotation_id).values(revision=2)
        )
        await writer.flush()

        async def sweep() -> int:
            async with sessionmaker() as db:
                swept = await purge.tombstone_orphans(db)
                await db.commit()
                return swept

        sweeping = asyncio.create_task(sweep())
        await asyncio.sleep(0.5)
        await writer.commit()
        await sweeping

    async with sessionmaker() as db:
        row = await db.get_one(Asset, mask)
        assert row.deleted_at is None
