"""Tracked shapes on video frames (``specs/geometry/volume-v1.md`` §8).

Shapes of one task, target and author that name the same track are one object's keyframes.
Between two keyframes in view the object lies interpolated; after a track's last keyframe, or
up to one marking it out of view (the payload's ``outside``), a track of several keyframes is
held where it was. :func:`shown_at` gives what a client shows on one frame, :func:`track_frames`
every frame of a track up to the video's last. The web app's ``@yggdrasil/viewer-shell``
``tracks.ts`` implements the same rules; both check ``specs/geometry/vectors/tracks-v1.json``.
"""

from __future__ import annotations

import math
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Generic, TypeVar

__all__ = [
    "Keyframe",
    "Shown",
    "interpolate_geometry",
    "resample_ring",
    "shown_at",
    "track_frames",
]

T = TypeVar("T")

Point = tuple[float, float]


def _point(position: Sequence[Any]) -> Point:
    return (float(position[0]), float(position[1]))


def _lerp(a: Point, b: Point, t: float) -> list[float]:
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]


def _lerp_all(a: Sequence[Any], b: Sequence[Any], t: float) -> list[list[float]] | None:
    if len(a) != len(b):
        return None
    return [_lerp(_point(p), _point(q), t) for p, q in zip(a, b, strict=True)]


def resample_ring(ring: Sequence[Sequence[Any]], n: int) -> list[list[float]]:
    """A closed ring (last position equal to the first) resampled to ``n`` points equally spaced
    along its perimeter, starting at its first vertex; closed again."""
    points = [_point(p) for p in ring[:-1]]
    if not points:
        return []
    edges = [
        math.hypot(points[(i + 1) % len(points)][0] - p[0], points[(i + 1) % len(points)][1] - p[1])
        for i, p in enumerate(points)
    ]
    perimeter = sum(edges)
    out: list[list[float]] = []
    edge = 0
    before = 0.0
    for k in range(n):
        at = perimeter * k / n
        while edge < len(points) - 1 and before + edges[edge] < at:
            before += edges[edge]
            edge += 1
        p = points[edge]
        q = points[(edge + 1) % len(points)]
        length = edges[edge]
        out.append(_lerp(p, q, (at - before) / length if length > 0 else 0.0))
    if out:
        out.append(list(out[0]))
    return out


def interpolate_geometry(
    a: Mapping[str, Any], b: Mapping[str, Any], t: float
) -> dict[str, Any] | None:
    """The geometry between ``a`` (at ``t`` 0) and ``b`` (``t`` 1), or None where §8 defines
    none."""
    kind = a.get("type")
    if b.get("type") != kind:
        return None
    try:
        if kind == "Point":
            return {
                "type": "Point",
                "coordinates": _lerp(_point(a["coordinates"]), _point(b["coordinates"]), t),
            }
        if kind == "Box":
            return {
                "type": "Box",
                "min": _lerp(_point(a["min"]), _point(b["min"]), t),
                "max": _lerp(_point(a["max"]), _point(b["max"]), t),
            }
        if kind in ("Ellipse", "OrientedBox"):
            axes = _lerp_all(a["axes"], b["axes"], t)
            if axes is None:
                return None
            return {
                "type": kind,
                "center": _lerp(_point(a["center"]), _point(b["center"]), t),
                "axes": axes,
            }
        if kind == "LineString":
            line = _lerp_all(a["coordinates"], b["coordinates"], t)
            return None if line is None else {"type": "LineString", "coordinates": line}
        if kind == "MultiLineString":
            if len(a["coordinates"]) != len(b["coordinates"]):
                return None
            lines = [
                _lerp_all(p, q, t) for p, q in zip(a["coordinates"], b["coordinates"], strict=True)
            ]
            if any(line is None for line in lines):
                return None
            return {"type": "MultiLineString", "coordinates": lines}
        if kind == "Polygon":
            # Outer rings only: polygons with holes are not interpolated.
            if len(a["coordinates"]) != 1 or len(b["coordinates"]) != 1:
                return None
            ring_a, ring_b = a["coordinates"][0], b["coordinates"][0]
            if len(ring_a) == len(ring_b):
                ring = _lerp_all(ring_a, ring_b, t)
            else:
                n = max(len(ring_a), len(ring_b)) - 1
                ring = _lerp_all(resample_ring(ring_a, n), resample_ring(ring_b, n), t)
            return None if ring is None else {"type": "Polygon", "coordinates": [ring]}
    except (KeyError, IndexError, TypeError, ValueError):
        return None
    return None


@dataclass(frozen=True)
class Keyframe(Generic[T]):
    """One keyframe of a track: a shape on video frame ``frame`` (of one task, target and
    author), its ``geometry``, whether it marks the track out of view, and what it stands for."""

    track: str
    frame: int
    geometry: Mapping[str, Any]
    item: T
    outside: bool = False


@dataclass(frozen=True)
class Shown(Generic[T]):
    """A track's object on a frame with no keyframe of it: the keyframe before (``origin``, whose
    label it shows), where, and whether it is held there rather than interpolated."""

    track: str
    origin: T
    frame: int
    geometry: dict[str, Any]
    held: bool = False


def _by_track(keyframes: Sequence[Keyframe[T]]) -> dict[str, list[Keyframe[T]]]:
    tracks: dict[str, list[Keyframe[T]]] = {}
    for keyframe in keyframes:
        tracks.setdefault(keyframe.track, []).append(keyframe)
    for listed in tracks.values():
        listed.sort(key=lambda k: k.frame)
    return tracks


def _between(
    track: str,
    listed: list[Keyframe[T]],
    before: Keyframe[T],
    after: Keyframe[T] | None,
    frame: int,
) -> Shown[T] | None:
    if before.outside:
        return None
    if after is not None and not after.outside:
        t = (frame - before.frame) / (after.frame - before.frame)
        geometry = interpolate_geometry(before.geometry, after.geometry, t)
        return None if geometry is None else Shown(track, before.item, frame, geometry)
    if len(listed) > 1:
        return Shown(track, before.item, frame, dict(before.geometry), held=True)
    return None


def shown_at(keyframes: Sequence[Keyframe[T]], frame: int) -> list[Shown[T]]:
    """What is shown on ``frame`` of the tracks ``keyframes`` (one task, target and author)
    where none has a keyframe there: interpolated or held objects, in order of their tracks'
    first appearance in ``keyframes``."""
    out: list[Shown[T]] = []
    for track, listed in _by_track(keyframes).items():
        if any(k.frame == frame for k in listed):
            continue
        before = max((k for k in listed if k.frame < frame), key=lambda k: k.frame, default=None)
        after = min((k for k in listed if k.frame > frame), key=lambda k: k.frame, default=None)
        if before is None:
            continue
        shown = _between(track, listed, before, after, frame)
        if shown is not None:
            out.append(shown)
    return out


def track_frames(keyframes: Sequence[Keyframe[T]], last_frame: int | None) -> Iterator[Shown[T]]:
    """Every frame on which a track of ``keyframes`` is shown without a keyframe, track by track
    and frame by frame: between its keyframes, and after its last one up to ``last_frame`` (the
    video's last frame, from 0; None when unknown, and then nothing after the last keyframe)."""
    for track, listed in _by_track(keyframes).items():
        for i, before in enumerate(listed):
            after = listed[i + 1] if i + 1 < len(listed) else None
            if after is not None and after.frame == before.frame:
                continue
            end = after.frame - 1 if after is not None else last_frame
            if end is None:
                continue
            for frame in range(before.frame + 1, end + 1):
                shown = _between(track, listed, before, after, frame)
                if shown is None:
                    break
                yield shown
