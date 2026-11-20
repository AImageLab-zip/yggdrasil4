"""Multiple annotators per item: independent opinions, consensus annotations and task
assignments."""

import uuid
from typing import Any

from conftest import SignIn
from test_annotations import TASKS, Lab, envelope, lab  # noqa: F401
from test_data import _bucket_configured, data  # noqa: F401 (fixtures)
from test_projects import problem_type

from ygg_api import contracts

ENVELOPE = "urn:ygg:schema:annotation:envelope:1"


def tasks_v3(**finding: Any) -> list[dict[str, Any]]:
    """The lab's tasks with `finding` (series level, two readers) changed and independent."""
    changed = []
    for task in TASKS:
        task = {**task}
        if task["id"] == "finding":
            task.update({"independent": True, **finding})
        changed.append(task)
    return changed


async def publish_v3(setup: Lab, version: int = 3, **finding: Any) -> None:
    published = await setup.publish(version, tasks_v3(**finding))
    assert published.status_code == 201, published.text


def ids(response: Any) -> set[str]:
    return {item["id"] for item in response.json()["items"]}


async def test_independent_opinions_stay_hidden_until_submitted(lab: Lab) -> None:  # noqa: F811
    await publish_v3(lab)
    tree = await lab.tree()
    series = tree.series[0]
    first = await lab.annotate(
        lab.annotator.http, "finding", "series", series, version=3, status="submitted"
    )
    params = {"targetId": series}
    hidden = await lab.other.http.get(f"{lab.url}/annotations", params=params)
    assert hidden.status_code == 200 and ids(hidden) == set()
    url = f"{lab.url}/annotations/{first['id']}"
    for path in (url, f"{url}/revisions"):
        refused = await lab.other.http.get(path)
        assert (refused.status_code, problem_type(refused)) == (404, "not-found")
    # Admins see every opinion; the author their own.
    for http in (lab.admin, lab.annotator.http):
        assert ids(await http.get(f"{lab.url}/annotations", params=params)) == {first["id"]}

    # A draft of one's own does not open the others' opinions; a submission does.
    second = await lab.annotate(lab.other.http, "finding", "series", series, version=3)
    assert ids(await lab.other.http.get(f"{lab.url}/annotations", params=params)) == {second["id"]}
    submitted = await lab.status(lab.other.http, second, "submitted")
    assert submitted.status_code == 200, submitted.text
    seen = await lab.other.http.get(f"{lab.url}/annotations", params=params)
    assert ids(seen) == {first["id"], second["id"]}
    assert (await lab.other.http.get(url)).status_code == 200

    # Tasks that are not independent show every opinion, as before.
    await publish_v3(lab, 4, independent=False)
    later = await lab.tree()
    third = await lab.annotate(
        lab.annotator.http, "finding", "series", later.series[0], version=4, status="submitted"
    )
    shown = await lab.other.http.get(f"{lab.url}/annotations", params={"targetId": later.series[0]})
    assert ids(shown) == {third["id"]}


async def consensus_body(
    setup: Lab, series: str, inputs: list[str], rule: str = "majority-vote", **extra: Any
) -> dict[str, Any]:
    body = setup.body("finding", "series", series, version=3, status="submitted")
    return {
        **body,
        "consensus": rule,
        "provenance": {"method": "automatic", "derivedFrom": inputs},
        **extra,
    }


async def test_a_consensus_names_its_inputs_and_counts_as_no_reader(lab: Lab) -> None:  # noqa: F811
    await publish_v3(lab)
    tree = await lab.tree()
    series = tree.series[0]
    opinions = [
        await lab.annotate(http, "finding", "series", series, version=3, status="submitted")
        for http in (lab.annotator.http, lab.other.http)
    ]
    inputs = [opinion["id"] for opinion in opinions]
    url = f"{lab.url}/annotations"

    body = await consensus_body(lab, series, inputs)
    for http in (lab.annotator.http, lab.third.http):  # Admins record a consensus.
        refused = await lab.post(http, body)
        assert (refused.status_code, problem_type(refused)) == (403, "forbidden")
    made = await lab.post(lab.admin, body)
    assert made.status_code == 201, made.text
    consensus = made.json()
    assert consensus["consensus"] == "majority-vote"
    assert consensus["provenance"]["derivedFrom"] == inputs
    assert (
        list(
            contracts.validator(ENVELOPE).iter_errors(
                {**envelope(consensus), "consensus": consensus["consensus"]}
            )
        )
        == []
    )
    assert "consensus" not in opinions[0]
    retried = await lab.post(lab.admin, body)
    assert retried.status_code == 200

    # One live consensus per task and target, of live, non-draft opinions of both.
    again = await lab.post(lab.admin, await consensus_body(lab, series, inputs))
    assert (again.status_code, problem_type(again)) == (409, "consensus-exists")
    other_tree = await lab.tree()
    draft = await lab.annotate(
        lab.annotator.http, "finding", "series", other_tree.series[0], version=3
    )
    for bad in ([], [draft["id"]], [inputs[0]], [str(uuid.uuid7())]):
        wrong = await lab.post(lab.admin, await consensus_body(lab, other_tree.series[0], bad))
        assert wrong.status_code == 422, (bad, wrong.text)

    # It is no reader's: progress and the queue count the two opinions only.
    progress = (await lab.admin.get(f"{url}/progress")).json()
    finding = next(task for task in progress["tasks"] if task["task"] == "finding")
    assert finding["byStatus"]["submitted"] == 2
    assert finding["completed"] == 1

    # Any admin revises, submits or deletes a consensus; annotators do not.
    revised = await lab.revise(
        lab.admin,
        consensus,
        status="submitted",
        provenance={"method": "manual", "derivedFrom": inputs[:1]},
    )
    assert revised.status_code == 201, revised.text
    stranger = await lab.revise(lab.annotator.http, revised.json())
    assert (stranger.status_code, problem_type(stranger)) == (403, "forbidden")
    assert revised.json()["consensus"] == "majority-vote"

    # Annotators see it with the opinions once they submitted theirs.
    seen = await lab.other.http.get(url, params={"targetId": series})
    assert ids(seen) == {*inputs, consensus["id"]}


async def test_assigned_tasks_take_only_their_assignees(lab: Lab, sign_in: SignIn) -> None:  # noqa: F811
    await publish_v3(lab, assignment="assigned")
    tree = await lab.tree()
    series = tree.series[0]
    url = f"{lab.url}/assignments"

    # Before any assignment nobody annotates the task, and the queue does not offer it.
    refused = await lab.create(lab.annotator.http, "finding", "series", series, version=3)
    assert (refused.status_code, problem_type(refused)) == (403, "not-assigned")

    denied = await lab.annotator.http.put(
        f"{url}/finding", json={"userIds": [str(lab.annotator.id)]}
    )
    assert denied.status_code == 403
    viewer = await lab.data.ring.join(sign_in, role="viewer")
    wrong = await lab.admin.put(f"{url}/finding", json={"userIds": [str(viewer.id)]})
    assert (wrong.status_code, problem_type(wrong)) == (422, "not-an-annotator")
    unknown = await lab.admin.put(f"{url}/nothing", json={"userIds": []})
    assert (unknown.status_code, problem_type(unknown)) == (404, "unknown-task")

    assigned = await lab.admin.put(f"{url}/finding", json={"userIds": [str(lab.annotator.id)]})
    assert assigned.status_code == 200, assigned.text
    assert assigned.json() == {"task": "finding", "userIds": [str(lab.annotator.id)]}
    listed = await lab.other.http.get(url)
    assert listed.json() == {"items": [assigned.json()]}

    created = await lab.create(lab.annotator.http, "finding", "series", series, version=3)
    assert created.status_code == 201, created.text
    other = await lab.create(lab.other.http, "finding", "series", series, version=3)
    assert (other.status_code, problem_type(other)) == (403, "not-assigned")

    async def queued(http: Any) -> set[str]:
        tasks: set[str] = set()
        after = None
        while True:
            response = await http.get(
                f"{lab.url}/annotations/next", params={"after": after} if after else {}
            )
            item = response.json()["item"]
            if item is None:
                return tasks
            tasks.update(item["tasks"])
            after = item["after"]

    assert "finding" not in await queued(lab.other.http)
    await lab.admin.put(
        f"{url}/finding", json={"userIds": [str(lab.annotator.id), str(lab.other.id)]}
    )
    assert "finding" in await queued(lab.other.http)

    cleared = await lab.admin.put(f"{url}/finding", json={"userIds": []})
    assert cleared.json() == {"task": "finding", "userIds": []}
    assert (await lab.admin.get(url)).json() == {"items": []}
    events = (await lab.admin.get(f"{lab.url}/audit")).json()
    assert "task.assign" in [event["action"] for event in events]


async def test_another_readers_mask_stays_hidden_until_submitted(lab: Lab) -> None:  # noqa: F811
    """Audit SEC-07: a derived asset (a reader's mask) follows the independence of the
    annotation naming it, on the asset routes too."""
    tasks = [{**task, "independent": True} if task["id"] == "mask" else task for task in TASKS]
    published = await lab.publish(3, tasks)
    assert published.status_code == 201, published.text
    series = (await lab.tree()).series[0]
    mask = await lab.asset(series, role="derived", http=lab.annotator.http)
    await lab.annotate(
        lab.annotator.http, "mask", "series", series, version=3, assets=[mask], status="submitted"
    )

    async def readable(http: Any) -> bool:
        single = await http.get(f"{lab.url}/assets/{mask}")
        downloads = await http.post(f"{lab.url}/assets/downloads", json={"ids": [mask]})
        assert (single.status_code == 200) == (downloads.status_code == 200)
        return bool(single.status_code == 200)

    assert await readable(lab.annotator.http)
    assert await readable(lab.admin)
    assert not await readable(lab.other.http)
    # Once the other reader submitted their own, they see the first one's mask.
    own = await lab.asset(series, role="derived", http=lab.other.http)
    assert await readable(lab.annotator.http) is True
    await lab.annotate(
        lab.other.http, "mask", "series", series, version=3, assets=[own], status="submitted"
    )
    assert await readable(lab.other.http)
