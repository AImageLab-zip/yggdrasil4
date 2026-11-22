"""Item split across annotators: the computation, then the queue, the write check and progress
on a project."""

import hashlib
import uuid
from collections import Counter
from typing import Any

from test_annotations import Lab, lab  # noqa: F401
from test_data import _bucket_configured, data  # noqa: F401 (fixtures)
from test_multi_annotator import publish_v3
from test_projects import problem_type

from ygg_api.annotations.split import Design, compute, compute_correctors

SITE_A = uuid.uuid7()
SITE_B = uuid.uuid7()


def design(
    name: str, readers: int = 1, overlap: int = 0, seed: int = 0, correctors: int = 0
) -> Design:
    return Design(
        design=name,
        readers=readers,
        overlap=overlap,
        seed=seed,
        salt="project|task",
        correctors=correctors,
    )


def loads(split: dict[uuid.UUID, set[uuid.UUID]]) -> Counter[uuid.UUID]:
    return Counter(user for users in split.values() for user in users)


def items(count: int, site: uuid.UUID | None = None) -> dict[uuid.UUID, uuid.UUID | None]:
    return {uuid.uuid7(): site for _ in range(count)}


def test_balanced_gives_each_item_its_readers_and_even_loads() -> None:
    found = items(10)
    pool = dict.fromkeys([uuid.uuid7() for _ in range(3)])
    split = compute(design("balanced", readers=2), found, pool, {}, set())
    assert all(len(users) == 2 for users in split.values())
    assert sorted(loads(split).values()) == [6, 7, 7]
    # The same items, pool and seed give the same split; another seed another one.
    assert compute(design("balanced", readers=2), found, pool, {}, set()) == split
    other = [compute(design("balanced", 2, seed=seed), found, pool, {}, set()) for seed in (1, 2)]
    assert any(each != split for each in other)
    # More readers than annotators: every annotator.
    assert all(
        len(users) == 3 for users in compute(design("balanced", 5), found, pool, {}, set()).values()
    )


def test_everyone_overlap_and_site_designs() -> None:
    found = items(20)
    pool = dict.fromkeys([uuid.uuid7() for _ in range(4)])
    everyone = compute(design("everyone"), found, pool, {}, set())
    assert all(users == set(pool) for users in everyone.values())

    overlap = compute(design("overlap", overlap=25), found, pool, {}, set())
    assert Counter(len(users) for users in overlap.values()) == {2: 5, 1: 15}
    assert max(loads(overlap).values()) - min(loads(overlap).values()) <= 1

    scoped = {**items(4, SITE_A), **items(4, SITE_B), **items(2, uuid.uuid7())}
    a, b, anywhere = uuid.uuid7(), uuid.uuid7(), uuid.uuid7()
    by_site = compute(design("site"), scoped, {a: SITE_A, b: SITE_B, anywhere: None}, {}, set())
    for item, users in by_site.items():
        expected = {SITE_A: a, SITE_B: b}.get(scoped[item], anywhere)  # type: ignore[arg-type]
        assert users == {expected}


def test_new_items_join_and_annotators_come_and_go() -> None:
    found = items(12)
    first, second = uuid.uuid7(), uuid.uuid7()
    pool: dict[uuid.UUID, uuid.UUID | None] = {first: None, second: None}
    split = compute(design("balanced"), found, pool, {}, set())

    # New items leave the earlier ones where they were.
    more = {**found, **items(4)}
    grown = compute(design("balanced"), more, pool, split, set())
    assert all(grown[item] == split[item] for item in found)
    assert sorted(loads(grown).values()) == [8, 8]

    # A newcomer takes a share of the items nobody started; started work keeps its reader.
    started = {(item, user) for item, users in list(grown.items())[:6] for user in users}
    third = uuid.uuid7()
    joined = compute(design("balanced"), more, {**pool, third: None}, grown, started)
    assert sorted(loads(joined).values()) == [5, 5, 6]
    assert all(user in joined[item] for item, user in started)

    # Work started before the split (no stored reader) keeps its reader too.
    fresh = compute(design("balanced"), more, pool, {}, started)
    assert all(user in fresh[item] for item, user in started)

    # Someone leaves: their unstarted items go to the others, their started ones stay theirs.
    left = compute(design("balanced"), more, {first: None, third: None}, joined, started)
    assert {item for item, users in left.items() if second in users} == {
        item for item, user in started if user == second
    }
    assert all(len(users) >= 1 for users in left.values())


def test_correctors_are_assigned_among_the_items_non_readers() -> None:
    found = items(12)
    pool = dict.fromkeys([uuid.uuid7() for _ in range(4)])
    plan = design("balanced", readers=2, correctors=1)
    readers = compute(plan, found, pool, {}, set())
    correctors = compute_correctors(plan, found, pool, readers, {}, set())
    assert all(len(users) == 1 and not users & readers[item] for item, users in correctors.items())
    assert sorted(loads(correctors).values()) == [3, 3, 3, 3]
    assert compute_correctors(plan, found, pool, readers, {}, set()) == correctors
    # None asked: none assigned. More than there are non-readers: all of them.
    assert compute_correctors(design("balanced", 2), found, pool, readers, {}, set()) == {}
    many = design("balanced", readers=2, correctors=5)
    assert all(
        len(users) == 2
        for users in compute_correctors(many, found, pool, readers, {}, set()).values()
    )

    # A correction started keeps its corrector, who is never made a reader of that item.
    item = next(iter(found))
    outsider = next(user for user in pool if user not in readers[item] | correctors[item])
    started = {(item, outsider)}
    again = compute(plan, found, pool, {}, set(), started)
    assert outsider not in again[item]
    kept = compute_correctors(plan, found, pool, again, {}, started)
    assert outsider in kept[item]


def test_corrector_loads_are_even_when_only_a_chain_of_moves_evens_them() -> None:
    # Each item's correctors come from its two non-readers, so evening the loads can take
    # passing items along several annotators. Fixed draws, among them ones (6, 40, 64, 76, 94)
    # that single moves left at [2, 3, 3, 4].
    plan = design("balanced", readers=2, correctors=1)
    for seed in range(100):
        ids = [
            uuid.UUID(bytes=hashlib.sha256(f"{seed}|{n}".encode()).digest()[:16]) for n in range(16)
        ]
        found = dict.fromkeys(ids[:12])
        pool = dict.fromkeys(ids[12:])
        readers = compute(plan, found, pool, {}, set())
        correctors = compute_correctors(plan, found, pool, readers, {}, set())
        assert all(not users & readers[item] for item, users in correctors.items())
        assert sorted(loads(correctors).values()) == [3, 3, 3, 3], seed


# --- On a project ------------------------------------------------------------------------------


async def queued(setup: Lab, http: Any, task: str) -> set[str]:
    """The targets the queue offers ``task`` on to ``http``'s member."""
    found: set[str] = set()
    after = None
    while True:
        response = await http.get(
            f"{setup.url}/annotations/next", params={"after": after} if after else {}
        )
        assert response.status_code == 200, response.text
        item = response.json()["item"]
        if item is None:
            return found
        if task in item["tasks"]:
            found.add(item["target"]["id"])
        after = item["after"]


async def test_a_split_task_offers_each_item_to_its_readers(lab: Lab) -> None:  # noqa: F811
    await publish_v3(lab, readers=1, assignment="assigned", split={"design": "balanced"})
    put = await lab.admin.put(
        f"{lab.url}/assignments/finding",
        json={"userIds": [str(lab.annotator.id), str(lab.other.id)]},
    )
    assert put.status_code == 200, put.text
    series = [(await lab.tree()).series[0] for _ in range(4)]

    splits = await lab.annotator.http.get(f"{lab.url}/splits")
    assert splits.status_code == 200, splits.text
    [finding] = splits.json()["items"]
    assert finding["task"] == "finding" and finding["items"] == 4
    assert sorted(reader["items"] for reader in finding["readers"]) == [2, 2]

    mine = await queued(lab, lab.annotator.http, "finding")
    theirs = await queued(lab, lab.other.http, "finding")
    assert len(mine) == 2 and len(theirs) == 2 and mine | theirs == set(series)
    # The work status marks the caller's assigned items, and only theirs.
    work = (await lab.annotator.http.get(f"{lab.url}/annotations/work")).json()["items"]
    assigned = {item["target"]["id"] for item in work if item.get("assigned")}
    assert assigned == mine

    # Only an item's reader starts an annotation of it.
    [foreign, *_] = sorted(theirs)
    refused = await lab.create(lab.annotator.http, "finding", "series", foreign, version=3)
    assert (refused.status_code, problem_type(refused)) == (403, "not-a-reader")
    for target in mine:
        made = await lab.annotate(
            lab.annotator.http, "finding", "series", target, version=3, status="submitted"
        )
        assert made["status"] == "submitted"
    assert await queued(lab, lab.annotator.http, "finding") == set()

    # One reader per item: two of four items are complete.
    progress = (await lab.admin.get(f"{lab.url}/annotations/progress")).json()
    task = next(task for task in progress["tasks"] if task["task"] == "finding")
    assert (task["targets"], task["completed"]) == (4, 2)

    # A newcomer takes a share of what nobody started: the other's two items.
    await lab.admin.put(
        f"{lab.url}/assignments/finding",
        json={"userIds": [str(lab.annotator.id), str(lab.other.id), str(lab.third.id)]},
    )
    after = (await lab.admin.get(f"{lab.url}/splits")).json()["items"][0]
    counts = {reader["userId"]: (reader["items"], reader["done"]) for reader in after["readers"]}
    assert counts[str(lab.annotator.id)] == (2, 2)
    assert counts[str(lab.other.id)][0] + counts[str(lab.third.id)][0] == 2
    assert counts[str(lab.third.id)][0] >= 1
    # A new item goes to the least loaded reader.
    late = (await lab.tree()).series[0]
    final = (await lab.admin.get(f"{lab.url}/splits")).json()["items"][0]
    assert final["items"] == 5
    assert late not in await queued(lab, lab.annotator.http, "finding")


async def test_a_site_limited_member_sees_its_sites_share_only(lab: Lab) -> None:  # noqa: F811
    """Audit SEC-08: the split's item count and readers' loads stay within the caller's site."""
    await publish_v3(lab, readers=1, assignment="assigned", split={"design": "balanced"})
    put = await lab.admin.put(
        f"{lab.url}/assignments/finding",
        json={"userIds": [str(lab.annotator.id), str(lab.other.id)]},
    )
    assert put.status_code == 200, put.text
    for _ in range(3):
        await lab.tree()
    await lab.tree(site=1)

    everything = (await lab.admin.get(f"{lab.url}/splits")).json()["items"][0]
    assert everything["items"] == 4
    assert sum(reader["items"] for reader in everything["readers"]) == 4
    scoped = await lab.scoped.http.get(f"{lab.url}/splits")
    assert scoped.status_code == 200, scoped.text
    [mine] = scoped.json()["items"]
    assert mine["items"] == 1
    assert sum(reader["items"] for reader in mine["readers"]) == 1


async def test_assigned_correctors_alone_correct_an_item(lab: Lab) -> None:  # noqa: F811
    await publish_v3(
        lab,
        readers=1,
        correction=True,
        assignment="assigned",
        split={"design": "balanced", "correctors": 1},
    )
    members = [lab.annotator, lab.other, lab.third]
    put = await lab.admin.put(
        f"{lab.url}/assignments/finding", json={"userIds": [str(m.id) for m in members]}
    )
    assert put.status_code == 200, put.text
    series = (await lab.tree()).series[0]
    splits = (await lab.admin.get(f"{lab.url}/splits")).json()["items"]
    [finding] = splits
    assert [load["items"] for load in finding["readers"]] == [1]
    assert [load["items"] for load in finding["correctors"]] == [1]
    reader = next(m for m in members if str(m.id) == finding["readers"][0]["userId"])
    corrector = next(m for m in members if str(m.id) == finding["correctors"][0]["userId"])
    [outsider] = [m for m in members if m is not reader and m is not corrector]

    # Each member learns their own stage on the item, and how many readers it has.
    async def stage(member: Any) -> list[dict[str, Any]]:
        response = await member.http.get(
            f"{lab.url}/annotations/stages", params={"target": [series, str(uuid.uuid4())]}
        )
        assert response.status_code == 200, response.text
        return list(response.json()["items"])

    def entry(found: str | None, corrects: bool) -> list[dict[str, Any]]:
        return [
            {
                "task": "finding",
                "targetId": series,
                "stage": found,
                "corrects": corrects,
                "readers": 1,
            }
        ]

    assert await stage(reader) == entry("reader", False)
    assert await stage(corrector) == entry("corrector", True)
    assert await stage(outsider) == entry(None, False)

    reading = await lab.annotate(
        reader.http, "finding", "series", series, version=3, status="submitted"
    )
    derived = {"method": "manual", "derivedFrom": [reading["id"]]}
    params = {"targetId": series}
    # The outsider is no corrector of the item: offered nothing, shown nothing, refused.
    assert series not in await queued(lab, outsider.http, "finding")
    seen = await outsider.http.get(f"{lab.url}/annotations", params=params)
    assert seen.json()["items"] == []
    refused = await lab.create(
        outsider.http, "finding", "series", series, version=3, provenance=derived
    )
    assert (refused.status_code, problem_type(refused)) == (403, "not-a-corrector")

    assert series in await queued(lab, corrector.http, "finding")
    seen = await corrector.http.get(f"{lab.url}/annotations", params=params)
    assert {item["id"] for item in seen.json()["items"]} == {reading["id"]}
    made = await lab.create(
        corrector.http,
        "finding",
        "series",
        series,
        version=3,
        status="submitted",
        provenance=derived,
    )
    assert made.status_code == 201, made.text
    assert made.json()["correction"] is True
    assert series not in await queued(lab, corrector.http, "finding")
    progress = (await lab.admin.get(f"{lab.url}/annotations/progress")).json()
    task = next(task for task in progress["tasks"] if task["task"] == "finding")
    assert task["completed"] == 1
    after = (await lab.admin.get(f"{lab.url}/splits")).json()["items"][0]
    assert after["correctors"] == [{"userId": str(corrector.id), "items": 1, "done": 1}]
