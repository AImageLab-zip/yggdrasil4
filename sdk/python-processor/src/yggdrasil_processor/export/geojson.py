"""Shapes on whole-slide images as GeoJSON (``specs/export/native-v1.md`` §10, WP-88).

One FeatureCollection per task, slide and reader, as pathology tools (QuPath, for one) import
them: coordinates are level-0 pixels with the origin at the top-left *corner* of the slide (a
``slide`` selector's integer coordinates are pixel centres, so every coordinate gains ½), ``y``
downwards. Boxes, ellipses and oriented boxes become polygons (an ellipse's outline of 64
points); the selector itself stays in the feature's properties.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any

ELLIPSE_POINTS = 64

Position = list[float]


def _corner(position: Sequence[Any]) -> Position:
    return [float(position[0]) + 0.5, float(position[1]) + 0.5]


def _ring(points: Sequence[Position]) -> list[Position]:
    """A closed ring of corner-origin positions."""
    ring = [_corner(p) for p in points]
    if ring and ring[0] != ring[-1]:
        ring.append(list(ring[0]))
    return ring


def geometry(shape: Mapping[str, Any]) -> dict[str, Any] | None:
    """A selector geometry as a GeoJSON geometry, or None for one GeoJSON cannot hold."""
    kind = shape.get("type")
    if kind == "Point":
        return {"type": "Point", "coordinates": _corner(shape["coordinates"])}
    if kind == "LineString":
        return {"type": "LineString", "coordinates": [_corner(p) for p in shape["coordinates"]]}
    if kind == "MultiLineString":
        return {
            "type": "MultiLineString",
            "coordinates": [[_corner(p) for p in line] for line in shape["coordinates"]],
        }
    if kind == "Polygon":
        return {"type": "Polygon", "coordinates": [_ring(ring) for ring in shape["coordinates"]]}
    if kind == "Box":
        (x0, y0), (x1, y1) = shape["min"], shape["max"]
        corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
        return {"type": "Polygon", "coordinates": [_ring(corners)]}
    if kind in ("Ellipse", "OrientedBox"):
        cx, cy = float(shape["center"][0]), float(shape["center"][1])
        first, second = shape["axes"][0], shape["axes"][1]
        ax, ay = float(first[0]), float(first[1])
        bx, by = float(second[0]), float(second[1])
        if kind == "Ellipse":
            points = []
            for i in range(ELLIPSE_POINTS):
                t = 2 * math.pi * i / ELLIPSE_POINTS
                c, s = math.cos(t), math.sin(t)
                points.append([cx + ax * c + bx * s, cy + ay * c + by * s])
        else:
            points = [
                [cx + sa * ax + sb * bx, cy + sa * ay + sb * by]
                for sa, sb in ((1, 1), (-1, 1), (-1, -1), (1, -1))
            ]
        return {"type": "Polygon", "coordinates": [_ring(points)]}
    return None


def feature(record: Mapping[str, Any], names: Mapping[str, str]) -> dict[str, Any] | None:
    """A shape annotation (a table record of §7) as a GeoJSON Feature, or None without a shape."""
    selector = record.get("selector") or {}
    shape = selector.get("geometry")
    if not isinstance(shape, Mapping):
        return None
    converted = geometry(shape)
    if converted is None:
        return None
    body = record.get("body") or {}
    label = body.get("label") if isinstance(body, Mapping) else None
    properties: dict[str, Any] = {
        "objectType": "annotation",
        "annotation": record["id"],
        "task": record["task"],
        "type": record["type"],
        "status": record["status"],
        "label": label,
    }
    if isinstance(label, str):
        properties["classification"] = {"name": names.get(label, label)}
    if isinstance(body, Mapping) and isinstance(body.get("measurements"), Mapping):
        properties["measurements"] = body["measurements"]
    plane = selector.get("plane")
    if isinstance(plane, int) and not isinstance(plane, bool):
        # A plane of a slide of several (a confocal stack; contracts 1.14.0).
        properties["plane"] = plane
    properties["selector"] = selector
    return {"type": "Feature", "id": record["id"], "geometry": converted, "properties": properties}


def collection(features: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    return {"type": "FeatureCollection", "features": list(features)}
