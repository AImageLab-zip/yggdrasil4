"""Region grow: the interactive test processor.

On each prompt it grows a region on the prompted slice from the points inside the object, over
the connected pixels whose value lies within ``tolerance`` of each point's, and takes away what
grows from the points outside it. A box keeps the region inside it, and grows from its centre
when no point is inside the object. It stands in for a real model (``processors/sam-click/``) in
the end-to-end tests, on the CPU, with numpy only.

    ygg-processor serve region_grow:handle --descriptor descriptor.json …
"""

from __future__ import annotations

from typing import Any

import numpy as np

from yggdrasil_processor import Message, Prompt, Session
from yggdrasil_processor.session import error_message, mask_message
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
