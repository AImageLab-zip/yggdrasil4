"""Masks of video frames (WP-87): a labelmap task on a video entry holds one mask per reader,
target and frame, which the envelope's `frame` names; consensus is per frame too."""

import json
from typing import Any

from test_annotations import LABEL, TASKS, TYPES, Lab, envelope, lab  # noqa: F401
from test_data import SEED, _bucket_configured, data  # noqa: F401 (fixtures)
from test_manifests import publication
from test_projects import problem_type

from ygg_api import contracts

ENVELOPE = "urn:ygg:schema:annotation:envelope:1"
VIDEO = {
    "id": "endoscopy",
    "plugin": "ygg.video@1",
    "name": "Endoscopy",
    "formats": ["mp4", "webm"],
    "deid": {"profile": "strip-metadata"},
    "layout": "player",
}
FRAMES = {
    "id": "instruments",
    "name": "Instruments",
    "type": "ygg.segmentation.labelmap@1",
    "level": "asset",
    "modality": "endoscopy",
    "frameRate": 1,
    "readers": 2,
    "independent": False,
    "config": {"labels": [LABEL]},
}


def video_manifest(version: int, tasks: list[dict[str, Any]]) -> str:
    document = json.loads(SEED)
    document["manifestVersion"] = version
    document["modalities"] = [*document["modalities"], VIDEO]
    document["tasks"] = tasks
    return json.dumps(document)


async def publish(setup: Lab, version: int, tasks: list[dict[str, Any]]) -> Any:
    body = publication(setup.data.ring.setup, video_manifest(version, tasks))
    response = await setup.admin.post(f"{setup.url}/manifests", json=body)
    if response.status_code != 201:
        await setup.data.ring.resync()
    return response


def frame_body(setup: Lab, asset: str, frame: int | None, **extra: Any) -> dict[str, Any]:
    TYPES.setdefault("instruments", FRAMES["type"])
    body = setup.body("instruments", "asset", asset, version=3, **extra)
    return body if frame is None else {**body, "frame": frame}


async def test_masks_of_video_frames(lab: Lab) -> None:  # noqa: F811
    published = await publish(lab, 3, [*TASKS, FRAMES])
    assert published.status_code == 201, published.text
    tree = await lab.tree(modality="endoscopy", plugin="ygg.video@1")
    asset = await lab.asset(tree.series[0])
    url = f"{lab.url}/annotations"

    # A mask of a video names its frame; nothing else does.
    missing = await lab.annotator.http.post(url, json=frame_body(lab, asset, None))
    assert (missing.status_code, problem_type(missing)) == (422, "frame-required")
    ct_series = (await lab.tree()).series[0]
    stray = await lab.annotator.http.post(
        url, json={**lab.body("finding", "series", ct_series), "frame": 3}
    )
    assert (stray.status_code, problem_type(stray)) == (422, "frame-unexpected")

    # One mask per reader and frame: frames 0 and 25 coexist, a second mask of frame 0 does not.
    made = []
    for frame in (0, 25):
        response = await lab.annotator.http.post(
            url, json=frame_body(lab, asset, frame, status="submitted")
        )
        assert response.status_code == 201, response.text
        made.append(response.json())
    assert [m["frame"] for m in made] == [0, 25]
    assert list(contracts.validator(ENVELOPE).iter_errors({**envelope(made[1]), "frame": 25})) == []
    again = await lab.annotator.http.post(url, json=frame_body(lab, asset, 0))
    assert (again.status_code, problem_type(again)) == (409, "annotation-exists")
    # The retry of a create must name the same frame.
    first_body = frame_body(lab, asset, 40)
    created = await lab.annotator.http.post(url, json=first_body)
    assert created.status_code == 201, created.text
    moved = await lab.annotator.http.post(url, json={**first_body, "frame": 41})
    assert (moved.status_code, problem_type(moved)) == (409, "id-taken")
    assert (await lab.annotator.http.post(url, json=first_body)).status_code == 200
    # Another reader has their own mask of frame 0; lists carry the frame.
    theirs = await lab.other.http.post(url, json=frame_body(lab, asset, 0, status="submitted"))
    assert theirs.status_code == 201, theirs.text
    listed = await lab.admin.get(url, params={"targetId": asset})
    assert sorted(item["frame"] for item in listed.json()["items"]) == [0, 0, 25, 40]
    assert "frame" not in (await lab.annotate(lab.annotator.http, "finding", "series", ct_series))

    # A consensus per frame, of that frame's opinions only.
    inputs = [made[0]["id"], theirs.json()["id"]]
    consensus = {
        **frame_body(lab, asset, 0, status="submitted"),
        "consensus": "staple",
        "provenance": {"method": "automatic", "derivedFrom": inputs},
    }
    wrong = await lab.reviewer.http.post(
        url,
        json={
            **consensus,
            "id": frame_body(lab, asset, 0)["id"],
            "frame": 25,
        },
    )
    assert (wrong.status_code, problem_type(wrong)) == (422, "consensus-inputs")
    recorded = await lab.reviewer.http.post(url, json=consensus)
    assert recorded.status_code == 201, recorded.text
    second = await lab.reviewer.http.post(
        url,
        json={
            **consensus,
            "id": frame_body(lab, asset, 0)["id"],
            "provenance": {"method": "automatic", "derivedFrom": [made[1]["id"]]},
            "frame": 25,
        },
    )
    assert second.status_code == 201, second.text
    twice = await lab.reviewer.http.post(
        url, json={**consensus, "id": frame_body(lab, asset, 0)["id"]}
    )
    assert (twice.status_code, problem_type(twice)) == (409, "consensus-exists")


async def test_masks_of_videos_are_asset_level(lab: Lab) -> None:  # noqa: F811
    series_level = {**FRAMES, "level": "series"}
    refused = await publish(lab, 3, [*TASKS, series_level])
    assert (refused.status_code, problem_type(refused)) == (422, "manifest-invalid")
    codes = [error.get("code") for error in refused.json()["errors"]]
    assert "video-mask-level" in codes
