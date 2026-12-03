"""`GET /v1/me/needs`: Home's "Needs you" figures in one request, each where the role allows."""

from typing import Any

from conftest import SignIn
from signing import Identity
from test_annotations import Lab, lab  # noqa: F401 (a fixture)
from test_data import _bucket_configured, data  # noqa: F401 (fixtures)
from test_members import new_email, set_keys


async def needs_of(http: Any, project_id: str) -> dict[str, Any]:
    response = await http.get("/v1/me/needs")
    assert response.status_code == 200, response.text
    [found] = [row for row in response.json() if row["projectId"] == project_id]
    return dict(found)


async def test_needs_count_what_waits_by_role(lab: Lab, sign_in: SignIn) -> None:  # noqa: F811
    project_id = str(lab.data.ring.setup.id)
    waiting, drafted = await lab.tree(), await lab.tree()

    # Both readers of a two-reader task submitted: the item waits for a consensus.
    for reader in (lab.annotator, lab.other):
        await lab.annotate(reader.http, "finding", "series", waiting.series[0], status="submitted")
    # One reader alone is not enough; a draft is the annotator's own.
    await lab.annotate(lab.annotator.http, "finding", "series", drafted.series[0])
    # Someone whose keys are set waits for the project key.
    email = new_email()
    http, _ = await sign_in(email)
    await set_keys(http, Identity())
    invited, _ = await lab.data.ring.invite(email, "viewer")
    assert invited.status_code == 201 and invited.json()["state"] == "awaiting_key"

    admin = await needs_of(lab.admin, project_id)
    assert admin["awaitingKey"] == 1
    assert (admin["consensus"], admin["consensusItem"]) == (1, waiting.series[0])
    assert admin["readyReleases"] == 0
    # Failed jobs warn nowhere (owner, 3 Dec 2026): Home does not count them.
    assert "failedJobs" not in admin

    annotator = await needs_of(lab.annotator.http, project_id)
    assert (annotator["drafts"], annotator["draftItem"]) == (1, drafted.series[0])
    # The queue: the items "Next item" still offers, as the worklist marks them to do.
    work = await lab.annotator.http.get(f"{lab.url}/annotations/work")
    assert work.status_code == 200, work.text
    todo = {item["target"]["id"] for item in work.json()["items"] if item["status"] == "todo"}
    assert todo and annotator["queue"] == len(todo)
    assert admin["queue"] is not None
    # Figures an annotator's role does not allow are null.
    for key in ("awaitingKey", "readyReleases", "consensus"):
        assert annotator.get(key) is None, key

    # An invitee waiting for the key has no needs yet.
    assert all(row["projectId"] != project_id for row in (await http.get("/v1/me/needs")).json())
