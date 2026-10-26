# ruff: noqa: F811  (pytest fixtures imported from test_annotations share their parameters' names)
"""Thumbnails and example images: two asset roles. A thumbnail is filed under its series
and left out of its counts and of the source listing; an example image belongs to the project,
under no row and no site, and every member of any site reads it."""

import os
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from test_annotations import Lab, lab  # noqa: F401
from test_data import _bucket_configured, asset_body, container_length, data, upload  # noqa: F401
from test_projects import problem_type

from ygg_api.instance import purge
from ygg_api.settings import Settings


def example_body(content: bytes, **overrides: Any) -> dict[str, Any]:
    body = asset_body("", content, role="example")
    del body["seriesId"]
    return {**body, **overrides}


async def put(lab: Lab, http: httpx2.AsyncClient, body: dict[str, Any], content: bytes) -> str:
    slots = await http.post(f"{lab.url}/assets", json={"assets": [body]})
    assert slots.status_code == 201, slots.text
    await upload(slots.json()["slots"][0], content)
    done = await http.post(f"{lab.url}/assets/{body['id']}/complete")
    assert done.status_code == 200, done.text
    return str(body["id"])


async def listed(lab: Lab, http: httpx2.AsyncClient, **query: str) -> list[str]:
    response = await http.get(f"{lab.url}/assets", params=query)
    assert response.status_code == 200, response.text
    return [item["id"] for item in response.json()["items"]]


async def test_thumbnails_stay_out_of_their_series(lab: Lab) -> None:
    tree = await lab.tree()
    series = tree.series[0]
    source = await lab.asset(series)
    thumbnail = await lab.asset(series, role="thumbnail")
    row = (await lab.admin.get(f"{lab.url}/series/{series}")).json()
    assert row["assetCount"] == 1  # The thumbnail is not counted.
    assert await listed(lab, lab.admin, seriesId=series) == [source]
    assert await listed(lab, lab.admin, seriesId=series, role="thumbnail") == [thumbnail]
    assert (await lab.admin.get(f"{lab.url}/assets/{thumbnail}")).json()["role"] == "thumbnail"
    # Readers of the series fetch it; members of another site do not see it.
    downloads = await lab.annotator.http.post(
        f"{lab.url}/assets/downloads", json={"ids": [thumbnail]}
    )
    assert downloads.status_code == 200, downloads.text
    assert await listed(lab, lab.scoped.http, role="thumbnail") == []
    hidden = await lab.scoped.http.get(f"{lab.url}/assets/{thumbnail}")
    assert hidden.status_code == 404
    # Writing one takes `data.upload`, as source assets do, and a series.
    content = os.urandom(container_length(100))
    refused = await lab.annotator.http.post(
        f"{lab.url}/assets", json={"assets": [asset_body(series, content, role="thumbnail")]}
    )
    assert (refused.status_code, problem_type(refused)) == (403, "forbidden")
    orphan = example_body(content, role="thumbnail")
    response = await lab.admin.post(f"{lab.url}/assets", json={"assets": [orphan]})
    assert response.status_code == 422, response.text
    # Listing derived assets stays refused: annotations reach them.
    derived = await lab.admin.get(f"{lab.url}/assets", params={"role": "derived"})
    assert derived.status_code == 422


async def test_example_images_belong_to_the_project(
    lab: Lab,
    settings: Settings,
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    content = os.urandom(container_length(100))
    example = await put(lab, lab.admin, example_body(content), content)
    row = (await lab.admin.get(f"{lab.url}/assets/{example}")).json()
    assert (row["role"], row["siteId"], row["seriesId"], row["studyId"], row["patientId"]) == (
        "example",
        None,
        None,
        None,
        None,
    )
    # Every member reads it, a member limited to a site included.
    for member in (lab.annotator, lab.scoped):
        assert (await member.http.get(f"{lab.url}/assets/{example}")).status_code == 200
        assert await listed(lab, member.http, role="example") == [example]
        downloads = await member.http.post(f"{lab.url}/assets/downloads", json={"ids": [example]})
        assert downloads.status_code == 200, downloads.text
    assert example not in await listed(lab, lab.admin)  # Not a source asset.

    # Writing one takes `manifest.edit`, and it names no parent.
    tree = await lab.tree()
    for http, body, status in (
        (lab.annotator.http, example_body(content), 403),
        (lab.admin, example_body(content, seriesId=tree.series[0]), 422),
        (lab.admin, example_body(content, patientId=tree.patient), 422),
    ):
        refused = await http.post(f"{lab.url}/assets", json={"assets": [body]})
        assert refused.status_code == status, refused.text
    forbidden = await lab.annotator.http.delete(f"{lab.url}/assets/{example}")
    assert forbidden.status_code == 403

    events = (await lab.admin.get(f"{lab.url}/audit")).json()
    uploaded = next(event for event in events if event.get("objectId") == example)
    assert uploaded["action"] == "example.upload"
    assert (await lab.admin.delete(f"{lab.url}/assets/{example}")).status_code == 204
    assert (await lab.scoped.http.get(f"{lab.url}/assets/{example}")).status_code == 404
    events = (await lab.admin.get(f"{lab.url}/audit")).json()
    assert [e["action"] for e in events if e.get("objectId") == example][-1] == "example.delete"

    # An abandoned example upload is swept like any other, audited without a site.
    pending = example_body(content)
    slots = await lab.admin.post(f"{lab.url}/assets", json={"assets": [pending]})
    assert slots.status_code == 201, slots.text
    async with sessionmaker() as db:
        later = datetime.now(UTC) + timedelta(days=2)
        assert await purge.tombstone_abandoned(db, settings, later) >= 1
        await db.commit()
    assert (await lab.admin.get(f"{lab.url}/assets/{pending['id']}")).status_code == 404


async def test_a_banner_is_the_projects_and_replaces_the_one_before(lab: Lab) -> None:
    async def banner() -> str | None:
        response = await lab.admin.get(lab.url)
        assert response.status_code == 200, response.text
        value = response.json()["bannerAssetId"]
        return None if value is None else str(value)

    assert await banner() is None
    content = os.urandom(container_length(100))
    first = await put(lab, lab.admin, example_body(content, role="banner"), content)
    assert await banner() == first
    row = (await lab.admin.get(f"{lab.url}/assets/{first}")).json()
    assert (row["role"], row["siteId"], row["seriesId"]) == ("banner", None, None)
    # Every member reads it, a member limited to a site included.
    for member in (lab.annotator, lab.scoped):
        assert (await member.http.get(f"{lab.url}/assets/{first}")).status_code == 200
        downloads = await member.http.post(f"{lab.url}/assets/downloads", json={"ids": [first]})
        assert downloads.status_code == 200, downloads.text
        assert (await member.http.get(lab.url)).json()["bannerAssetId"] == first

    # Writing one takes `manifest.edit`, and it names no parent.
    tree = await lab.tree()
    for http, body, status in (
        (lab.annotator.http, example_body(content, role="banner"), 403),
        (lab.admin, example_body(content, role="banner", seriesId=tree.series[0]), 422),
    ):
        refused = await http.post(f"{lab.url}/assets", json={"assets": [body]})
        assert refused.status_code == status, refused.text

    # A pending one changes nothing; completing it replaces the first, which is tombstoned.
    second_body = example_body(content, role="banner")
    slots = await lab.admin.post(f"{lab.url}/assets", json={"assets": [second_body]})
    assert slots.status_code == 201, slots.text
    assert await banner() == first
    await upload(slots.json()["slots"][0], content)
    done = await lab.admin.post(f"{lab.url}/assets/{second_body['id']}/complete")
    assert done.status_code == 200, done.text
    second = str(second_body["id"])
    assert await banner() == second
    assert (await lab.admin.get(f"{lab.url}/assets/{first}")).status_code == 404

    # Deleting it leaves the project without one.
    assert (await lab.annotator.http.delete(f"{lab.url}/assets/{second}")).status_code == 403
    assert (await lab.admin.delete(f"{lab.url}/assets/{second}")).status_code == 204
    assert await banner() is None
    events = (await lab.admin.get(f"{lab.url}/audit")).json()
    assert [
        (e["objectId"], e["action"]) for e in events if e.get("objectId") in (first, second)
    ] == [
        (first, "banner.upload"),
        (first, "banner.delete"),  # Replaced as the second one is completed.
        (second, "banner.upload"),
        (second, "banner.delete"),
    ]
