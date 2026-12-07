"""Progress and activity for the statistics page (`GET …/annotations/activity`, specs 1.68.0):
computed by the server from plaintext metadata, every reader for admins and the caller's own row
for anyone else."""

from typing import Any

from test_annotations import Lab, lab  # noqa: F401
from test_data import _bucket_configured, data  # noqa: F401 (fixtures)

DATASET = "Ground truth"


def reader(activity: dict[str, Any], kind: str, id_: str) -> dict[str, Any]:
    found: list[dict[str, Any]] = [
        r for r in activity["readers"] if r["kind"] == kind and r["id"] == id_
    ]
    assert len(found) == 1, activity["readers"]
    return found[0]


async def test_admins_see_every_reader(lab: Lab) -> None:  # noqa: F811
    tree = await lab.tree(studies=2)
    first, second = tree.series
    await lab.annotate(lab.annotator.http, "finding", "series", first, status="submitted")
    await lab.annotate(lab.other.http, "finding", "series", second)
    imported = await lab.create(
        lab.admin, "finding", "series", second, status="submitted", dataset=DATASET
    )
    assert imported.status_code == 201, imported.text

    response = await lab.admin.get(f"{lab.url}/annotations/activity")
    assert response.status_code == 200, response.text
    activity = response.json()
    assert activity["ownOnly"] is False
    annotator = reader(activity, "user", str(lab.annotator.id))
    assert annotator["submitted"] == 1 and annotator["draft"] == 0
    assert [t["task"] for t in annotator["tasks"]] == ["finding"]
    assert annotator["lastActive"] is not None
    assert reader(activity, "user", str(lab.other.id))["draft"] == 1
    # An import is listed as its dataset's, never as the importing admin's reading.
    assert reader(activity, "dataset", DATASET)["submitted"] == 1
    assert [r["kind"] for r in activity["readers"]] == ["user", "user", "dataset"]
    # The task figures are the progress endpoint's (where an import completes nothing).
    progress = (await lab.admin.get(f"{lab.url}/annotations/progress")).json()
    assert activity["tasks"] == progress["tasks"]
    # Thirty days, today last: the annotator's submission (an import is no member's reading).
    assert len(activity["days"]) == 30
    assert activity["days"][-1]["submitted"] == 1
    assert sum(day["submitted"] for day in activity["days"]) == 1


async def test_others_see_only_their_own_work(lab: Lab) -> None:  # noqa: F811
    tree = await lab.tree(studies=2)
    first, second = tree.series
    await lab.annotate(lab.annotator.http, "finding", "series", first, status="submitted")
    await lab.annotate(lab.other.http, "finding", "series", second, status="submitted")

    response = await lab.annotator.http.get(f"{lab.url}/annotations/activity")
    assert response.status_code == 200, response.text
    activity = response.json()
    assert activity["ownOnly"] is True
    assert [(r["kind"], r["id"]) for r in activity["readers"]] == [("user", str(lab.annotator.id))]
    # Only their own submissions by day; their queue still offers them work.
    assert sum(day["submitted"] for day in activity["days"]) == 1
    assert isinstance(activity["queueLeft"], int)
    # The task figures stay everyone's, as on the overview.
    finding = {t["task"]: t for t in activity["tasks"]}["finding"]
    assert finding["byStatus"]["submitted"] == 2


async def test_anonymous_callers_are_refused(lab: Lab, client: Any) -> None:  # noqa: F811
    response = await client.get(f"{lab.url}/annotations/activity")
    assert response.status_code == 401, response.text
