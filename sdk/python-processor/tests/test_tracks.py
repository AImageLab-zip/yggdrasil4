"""Tracked shapes on video frames (volume-v1 §8) against the shared vectors
(specs/geometry/vectors/tracks-v1.json), which the web app's `packages/viewer-shell` checks too."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import pytest

from yggdrasil_processor.tracks import Keyframe, shown_at, track_frames

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[3] / "specs/geometry/vectors/tracks-v1.json").read_text()
)


def close(a: Any, b: Any) -> bool:
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isclose(a, b, abs_tol=1e-9)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(close(x, y) for x, y in zip(a, b, strict=True))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(close(a[k], b[k]) for k in a)
    return bool(a == b)


def keyframes(case: dict[str, Any]) -> list[Keyframe[int]]:
    return [
        Keyframe(k["track"], k["frame"], k["geometry"], k["frame"], bool(k.get("outside")))
        for k in case["keyframes"]
    ]


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: str(c["name"]))
def test_shown_matches_the_vectors(case: dict[str, Any]) -> None:
    given = keyframes(case)
    for expected in case["frames"]:
        got = [
            {
                "track": s.track,
                "from": s.origin,
                "geometry": s.geometry,
                **({"held": True} if s.held else {}),
            }
            for s in shown_at(given, expected["frame"])
        ]
        assert close(got, expected["shown"]), (case["name"], expected["frame"], got)


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: str(c["name"]))
def test_every_frame_agrees_with_each_frame(case: dict[str, Any]) -> None:
    given = keyframes(case)
    last = 40
    listed = {(s.track, s.frame): s for s in track_frames(given, last)}
    for frame in range(last + 1):
        for s in shown_at(given, frame):
            assert listed.pop((s.track, frame)) == s
    assert listed == {}


def test_nothing_after_the_last_keyframe_without_the_video_length() -> None:
    point = {"type": "Point", "coordinates": [0, 0]}
    given = [Keyframe("a", 0, point, 0), Keyframe("a", 2, point, 2)]
    assert [s.frame for s in track_frames(given, None)] == [1]
    assert [s.frame for s in track_frames(given, 4)] == [1, 3, 4]
