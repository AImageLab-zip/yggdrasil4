"""Research options of a task (manifest 1.38.0, spec §6): randomised AI help, known answers and
self-rated confidence."""

import hashlib
import os
import uuid
from typing import Any

from sqlalchemy import literal, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.types import Uuid
from test_annotations import TYPES, Lab, lab  # noqa: F401
from test_data import _bucket_configured, data  # noqa: F401 (fixtures)
from test_multi_annotator import ids, publish_v3, tasks_v3
from test_projects import problem_type

from ygg_api.annotations import research
from ygg_api.annotations.models import Method
from ygg_api.annotations.service import Payload, Target, insert_processor_result
from ygg_api.data.models import KeyMode
from ygg_api.projects.models import Project
from yggdrasil_processor.crypto import SEALED_KEY_BYTES

PROJECT = uuid.UUID("0192f0c4-0000-7000-8000-000000000001")
TARGETS = [uuid.UUID(f"0192f0c4-0000-7000-8000-{n:012x}") for n in range(1, 9)]
ARMS = {
    # The same vectors as apps/web/src/annotate/research.test.ts.
    (50, 7): [True, True, False, True, False, True, False, True],
    (20, 0): [False, False, False, False, True, False, False, False],
}


async def test_the_arms_of_randomised_ai_help(
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    async with sessionmaker() as db:
        for (percent, seed), arms in ARMS.items():
            task = {"id": "finding", "randomAssist": {"percent": percent, "seed": seed}}
            assert [research.offered(PROJECT, task, target) for target in TARGETS] == arms
            # The server's SQL agrees with the hash.
            for target, arm in zip(TARGETS, arms, strict=True):
                held = research.withheld(PROJECT, task, literal(target, Uuid))
                assert await db.scalar(select(held)) is (not arm)
    assert research.offered(PROJECT, {"id": "finding"}, TARGETS[2])


async def propose(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
    series: str,
    version: int = 3,
) -> str:
    """A processor's proposal of `finding` on ``series``."""
    annotation_id = uuid.uuid7()
    async with sessionmaker() as db:
        project = await db.get_one(Project, lab.data.ring.setup.id)
        await insert_processor_result(
            db,
            project,
            annotation_id=annotation_id,
            processor="threshold",
            processor_version="1.2.0",
            job_id=uuid.uuid7(),
            parameters_hash=hashlib.sha256(b"").digest(),
            method=Method.AUTOMATIC,
            task_ref=f"finding@{version}",
            type_="ygg.classification.single@1",
            target=Target.model_validate({"kind": "series", "id": series}),
            payload=Payload(
                enc=os.urandom(64),
                epoch=1,
                key_mode=KeyMode.SEALED,
                sealed_key=bytes(SEALED_KEY_BYTES),
            ),
            assets=[],
        )
        await db.commit()
    return str(annotation_id)


async def test_withheld_ai_help_hides_proposals_until_one_submits(
    lab: Lab,  # noqa: F811
    sessionmaker: async_sessionmaker[AsyncSession],
) -> None:
    task = {"id": "finding", "randomAssist": {"percent": 50, "seed": 3}}
    await publish_v3(lab, readers=2, independent=False, randomAssist=task["randomAssist"])
    project = lab.data.ring.setup.id
    arms: dict[bool, str] = {}
    for _ in range(30):
        series = (await lab.tree()).series[0]
        arms.setdefault(research.offered(project, task, uuid.UUID(series)), series)
        if len(arms) == 2:
            break
    assert len(arms) == 2
    proposals = {arm: await propose(lab, sessionmaker, series) for arm, series in arms.items()}

    def listed(series: str) -> dict[str, str]:
        return {"targetId": series}

    # Offered: the annotator sees the proposal; withheld: not until they submit their own.
    seen = await lab.annotator.http.get(f"{lab.url}/annotations", params=listed(arms[True]))
    assert ids(seen) == {proposals[True]}
    hidden = await lab.annotator.http.get(f"{lab.url}/annotations", params=listed(arms[False]))
    assert ids(hidden) == set()
    single = await lab.annotator.http.get(f"{lab.url}/annotations/{proposals[False]}")
    assert (single.status_code, problem_type(single)) == (404, "not-found")
    # Admins see it.
    admin = await lab.admin.get(f"{lab.url}/annotations", params=listed(arms[False]))
    assert ids(admin) == {proposals[False]}

    mine = await lab.annotate(lab.annotator.http, "finding", "series", arms[False], version=3)
    drafted = await lab.annotator.http.get(f"{lab.url}/annotations", params=listed(arms[False]))
    assert ids(drafted) == {mine["id"]}
    submitted = await lab.status(lab.annotator.http, mine, "submitted")
    assert submitted.status_code == 200, submitted.text
    after = await lab.annotator.http.get(f"{lab.url}/annotations", params=listed(arms[False]))
    assert ids(after) == {mine["id"], proposals[False]}


async def finding(lab: Lab) -> dict[str, Any]:  # noqa: F811
    progress = (await lab.admin.get(f"{lab.url}/annotations/progress")).json()
    found: dict[str, Any] = {entry["task"]: entry for entry in progress["tasks"]}["finding"]
    return found


async def test_known_answers_are_admins_and_hidden_from_annotators(lab: Lab) -> None:  # noqa: F811
    await publish_v3(lab, readers=1, independent=False, knownAnswers=True)
    series = (await lab.tree()).series[0]
    params = {"targetId": series}

    known = await lab.annotate(
        lab.admin, "finding", "series", series, version=3, status="submitted"
    )
    assert known["reference"] is True
    # A known answer is no reading: the item still needs its reader.
    assert (await finding(lab))["completed"] == 0
    reading = await lab.annotate(
        lab.annotator.http, "finding", "series", series, version=3, status="submitted"
    )
    assert "reference" not in reading
    assert (await finding(lab))["completed"] == 1
    # Annotators never see it, even having submitted; admins do.
    seen = await lab.annotator.http.get(f"{lab.url}/annotations", params=params)
    assert ids(seen) == {reading["id"]}
    single = await lab.annotator.http.get(f"{lab.url}/annotations/{known['id']}")
    assert single.status_code == 404
    assert ids(await lab.admin.get(f"{lab.url}/annotations", params=params)) == {
        known["id"],
        reading["id"],
    }

    # An admin who is one of the task's assignees reads; a split does not stop known answers.
    await publish_v3(lab, 4, readers=1, knownAnswers=True, assignment="assigned")
    admin_id = str(lab.data.ring.setup.admin_id)
    assigned = await lab.admin.put(
        f"{lab.url}/assignments/finding", json={"userIds": [admin_id, str(lab.annotator.id)]}
    )
    assert assigned.status_code == 200, assigned.text
    other = (await lab.tree()).series[0]
    read = await lab.annotate(lab.admin, "finding", "series", other, version=4)
    assert "reference" not in read
    await publish_v3(
        lab, 5, readers=1, knownAnswers=True, split={"design": "balanced"}, independent=True
    )
    split_series = (await lab.tree()).series[0]
    made = await lab.annotate(lab.admin, "finding", "series", split_series, version=5)
    assert made["reference"] is True


async def test_a_confidence_task_is_bound_like_the_task_it_rates(lab: Lab) -> None:  # noqa: F811
    scale = [{"id": str(n), "name": str(n)} for n in range(1, 6)]
    confidence = {
        "id": "finding-confidence",
        "name": "Confidence",
        "type": "ygg.classification.ordinal@1",
        "level": "series",
        "modality": "ct",
        "config": {"scale": scale},
        "confidenceOf": "finding",
    }
    unbound = {**confidence, "level": "patient"}
    del unbound["modality"]
    refused = await lab.publish(3, [*tasks_v3(), unbound])
    assert (refused.status_code, problem_type(refused)) == (422, "manifest-invalid"), refused.text
    published = await lab.publish(3, [*tasks_v3(), confidence])
    TYPES["finding-confidence"] = confidence["type"]
    assert published.status_code == 201, published.text
    series = (await lab.tree()).series[0]
    rated = await lab.create(lab.annotator.http, "finding-confidence", "series", series, version=3)
    assert rated.status_code == 201, rated.text
