"""Region grow: the interactive test processor.

On each prompt it grows a region on the prompted slice from the points inside the object, over
the connected pixels whose value lies within ``tolerance`` of each point's, and takes away what
grows from the points outside it. A box keeps the region inside it, and grows from its centre
when no point is inside the object. It stands in for a real model (``processors/sam-click/``) in
the end-to-end tests, on the CPU, with numpy only.

    ygg-processor serve region_grow:handle --descriptor descriptor.json …

``handle_volume`` with ``descriptor-volume.json`` is its 3D variant, for volume results: one
object across the series, grown in 3D from points, boxes and scribbles, with lassos adding what
they enclose, changed by ``add``, ``undo`` and ``reset``.

    ygg-processor serve region_grow:handle_volume --descriptor descriptor-volume.json …
"""

from __future__ import annotations

from typing import Any

import numpy as np

from yggdrasil_processor import Message, Prompt, Session
from yggdrasil_processor.session import (
    Interaction,
    error_message,
    mask_message,
    request_of,
    volume_messages,
)
from yggdrasil_processor.volumes import load_series


def _volume(session: Session) -> Any:
    """The series as an ``[i, j, k]`` array, loaded on the session's first prompt."""
    if "volume" not in session.state:
        (series,) = session.job.targets_as("series")
        session.state["volume"] = load_series(series, session.job).data
    return session.state["volume"]


def grow(plane: Any, seeds: list[tuple[int, int]], tolerance: float) -> Any:
    """The pixels connected to any seed (4-connected) whose value lies within ``tolerance`` of
    that seed's, as a boolean array shaped like ``plane``."""
    region = np.zeros(plane.shape, dtype=bool)
    width, height = plane.shape
    for x, y in seeds:
        if not (0 <= x < width and 0 <= y < height) or region[x, y]:
            continue
        allowed = np.abs(plane - plane[x, y]) <= tolerance
        grown = np.zeros(plane.shape, dtype=bool)
        grown[x, y] = True
        for _ in range(4 * (width + height)):
            wider = grown.copy()
            wider[1:, :] |= grown[:-1, :]
            wider[:-1, :] |= grown[1:, :]
            wider[:, 1:] |= grown[:, :-1]
            wider[:, :-1] |= grown[:, 1:]
            wider &= allowed
            if np.array_equal(wider, grown):
                break
            grown = wider
        region |= grown
    return region


def handle(session: Session, message: Message) -> Message | None:
    if message.type != "prompt":
        return None
    prompt = Prompt.of(message)
    volume = _volume(session)
    if prompt.slice >= volume.shape[prompt.axis]:
        return error_message("the slice is outside the series", prompt.id)
    plane = np.take(volume, prompt.slice, axis=prompt.axis).astype(np.float64)
    tolerance = float(session.job.parameters["tolerance"])
    inside = [(p.x, p.y) for p in prompt.points if p.positive]
    outside = [(p.x, p.y) for p in prompt.points if not p.positive]
    width, height = plane.shape
    within = np.ones(plane.shape, dtype=bool)
    if prompt.box is not None:
        (x0, y0), (x1, y1) = prompt.box
        within[:] = False
        within[max(0, x0) : min(width, x1 + 1), max(0, y0) : min(height, y1 + 1)] = True
        if not inside:
            inside = [((x0 + x1) // 2, (y0 + y1) // 2)]
    region = grow(plane, inside, tolerance) & ~grow(plane, outside, tolerance) & within
    # The body runs over x + width·y: the transpose, row by row.
    mask = region.T.astype(np.uint8).tobytes()
    return mask_message(prompt, mask, width, height, score=1.0 if region.any() else 0.0)


# --- Volume results (descriptor-volume.json) ---------------------------------------------------


def grow_3d(volume: Any, seeds: list[tuple[int, int, int]], tolerance: float) -> Any:
    """The voxels connected to the seeds (6-connected) whose value lies within ``tolerance`` of
    the seeds' mean, as a boolean array shaped like ``volume``."""
    region = np.zeros(volume.shape, dtype=bool)
    seeds = [s for s in seeds if all(0 <= s[a] < volume.shape[a] for a in range(3))]
    if not seeds:
        return region
    level = float(np.mean([volume[s] for s in seeds]))
    allowed = np.abs(volume - level) <= tolerance
    for seed in seeds:
        region[seed] = allowed[seed]
    for _ in range(sum(volume.shape)):
        wider = region.copy()
        wider[1:] |= region[:-1]
        wider[:-1] |= region[1:]
        wider[:, 1:] |= region[:, :-1]
        wider[:, :-1] |= region[:, 1:]
        wider[:, :, 1:] |= region[:, :, :-1]
        wider[:, :, :-1] |= region[:, :, 1:]
        wider &= allowed
        if np.array_equal(wider, region):
            break
        region = wider
    return region


def _crop_voxels(interaction: Interaction) -> list[tuple[int, int, int]]:
    """The voxels of a stroke's crop that it marks."""
    if interaction.corners is None or interaction.stroke is None:
        return []
    (x0, y0), _ = interaction.corners
    width, _ = interaction.crop_size
    return [
        interaction.voxel(x0 + n % width, y0 + n // width)
        for n, value in enumerate(interaction.stroke)
        if value
    ]


def _object(volume: Any, interactions: list[Interaction], tolerance: float) -> Any:
    """The object the interactions describe, in order: positive ones add what they mark (a
    point, a box's centre or a scribble grows; a lasso adds what it encloses), negative ones take
    it away."""
    found = np.zeros(volume.shape, dtype=bool)
    for interaction in interactions:
        if interaction.kind == "lasso":
            marked = np.zeros(volume.shape, dtype=bool)
            for voxel in _crop_voxels(interaction):
                marked[voxel] = True
        else:
            if interaction.point is not None:
                seeds = [interaction.voxel(*interaction.point)]
            elif interaction.kind == "box" and interaction.corners is not None:
                (x0, y0), (x1, y1) = interaction.corners
                seeds = [interaction.voxel((x0 + x1) // 2, (y0 + y1) // 2)]
            else:
                seeds = _crop_voxels(interaction)
            marked = grow_3d(volume, seeds, tolerance)
        found = found | marked if interaction.positive else found & ~marked
    return found


def _answer(request: int, before: Any, after: Any) -> list[Message]:
    """``volume`` messages carrying the bounding box of what changed between two objects."""
    changed = np.argwhere(before != after)
    if len(changed) == 0:
        return volume_messages(request)
    low, high = changed.min(axis=0), changed.max(axis=0)
    region = after[low[0] : high[0] + 1, low[1] : high[1] + 1, low[2] : high[2] + 1]
    return volume_messages(
        request,
        region.astype(np.uint8).tobytes(order="F"),
        (int(low[0]), int(low[1]), int(low[2])),
        (int(high[0]), int(high[1]), int(high[2])),
    )


def handle_volume(session: Session, message: Message) -> list[Message] | None:
    """The 3D variant (``descriptor-volume.json``): one object across the series, changed by
    ``add``, ``undo`` and ``reset``; each answer is the region of the object that changed."""
    if message.type not in ("add", "undo", "reset"):
        return None
    volume = _volume(session).astype(np.float64)
    state = session.state
    interactions: list[Interaction] = state.setdefault("interactions", [])
    before = state.get("object")
    if before is None:
        before = np.zeros(volume.shape, dtype=bool)
    if message.type == "add":
        interaction = Interaction.of(message)
        request = interaction.id
        if interaction.slice >= volume.shape[interaction.axis]:
            return [error_message("the slice is outside the series", request)]
        interactions.append(interaction)
        state["undone"] = False
    elif message.type == "undo":
        request = request_of(message)
        if not interactions or state.get("undone"):
            return volume_messages(request)
        interactions.pop()
        state["undone"] = True
    else:
        request = request_of(message)
        interactions.clear()
    after = _object(volume, interactions, float(session.job.parameters["tolerance"]))
    state["object"] = after
    return _answer(request, before, after)
