"""Surface meshes (``ygg.mesh@1``): STL (binary and ASCII), PLY (ASCII and binary, either byte
order) and Wavefront OBJ, read with their vertices numbered as ``mesh`` selectors name them
(``data/entity-meta-v1`` ``MeshAssetStructure``): PLY and OBJ vertices in file order; STL, which
repeats a vertex in every triangle using it, one vertex per distinct position (its three
coordinates as 32-bit floats, -0 counted as 0) in order of first appearance. Faces are
triangles: polygons are split into fans from their first vertex, in file order.

The web app reads meshes the same way (``packages/deid/src/mesh/read.ts``); both check the
shared vectors in ``specs/geometry/vectors/mesh-v1.json``. A processor that writes a
``VertexSet`` or reads one must number vertices with :func:`read_mesh`, not a mesh library's
loader, which may merge, drop or reorder vertices. Needs the ``volumes`` extra (numpy).

    mesh = read_mesh(asset.read_bytes(), str(asset.format))
    mesh.vertices  # (N, 3) float32, in the file's units
    mesh.faces     # (M, 3) uint32
"""

from __future__ import annotations

import re
import struct
from dataclasses import dataclass
from typing import Literal

import numpy as np
import numpy.typing as npt

MeshFormat = Literal["stl", "ply", "obj"]

MAX_VERTICES = 2**32 - 2
"""Vertex numbers must fit below 2^32 - 1 (``VertexSet`` items)."""


class MeshError(ValueError):
    """The file is not a mesh this reads."""


@dataclass(frozen=True)
class Mesh:
    vertices: npt.NDArray[np.float32]
    """(N, 3): x, y, z of each vertex, numbered as ``mesh`` selectors name them."""
    faces: npt.NDArray[np.uint32]
    """(M, 3): the vertex numbers of each triangle."""
    encoding: Literal["ascii", "binary"]
    colors: npt.NDArray[np.uint8] | None = None
    """(N, 3): red, green and blue (0-255) of each vertex, when the file gives every vertex one."""


def read_mesh(data: bytes, format: str) -> Mesh:
    """Reads a mesh file of ``format`` (``stl``, ``ply`` or ``obj``, as the asset's metadata names
    it). Raises :class:`MeshError` on a file that is not one."""
    if format == "stl":
        return _read_stl(data)
    if format == "ply":
        return _read_ply(data)
    if format == "obj":
        return _read_obj(data)
    raise MeshError(f"not a mesh format: {format!r}")


def _finish(
    vertices: npt.NDArray[np.float32],
    faces: npt.NDArray[np.uint32],
    encoding: Literal["ascii", "binary"],
    colors: npt.NDArray[np.uint8] | None = None,
) -> Mesh:
    count = len(vertices)
    if count < 3:
        raise MeshError("the mesh has fewer than three vertices")
    if count > MAX_VERTICES:
        raise MeshError("the mesh has too many vertices")
    if len(faces) == 0:
        raise MeshError("the mesh has no faces (a point cloud?)")
    if not np.isfinite(vertices).all():
        raise MeshError("a vertex coordinate is not a finite number")
    if int(faces.max()) >= count:
        raise MeshError("a face names a vertex the mesh does not have")
    return Mesh(vertices, faces, encoding, colors)


def _fan(corners: list[int]) -> list[tuple[int, int, int]]:
    return [(corners[0], corners[i], corners[i + 1]) for i in range(1, len(corners) - 1)]


def _weld(
    corners: npt.NDArray[np.float32],
) -> tuple[npt.NDArray[np.float32], npt.NDArray[np.uint32]]:
    """Distinct positions of ``corners`` (K, 3) in order of first appearance, and each corner's
    vertex number."""
    positions = np.where(corners == 0, np.float32(0), corners).astype(np.float32)  # -0 is 0
    bits = np.ascontiguousarray(positions).view(np.uint32)
    _, first, inverse = np.unique(bits, axis=0, return_index=True, return_inverse=True)
    rank = np.empty(len(first), dtype=np.uint32)
    rank[np.argsort(first, kind="stable")] = np.arange(len(first), dtype=np.uint32)
    return positions[np.sort(first)], rank[inverse.reshape(-1)]


# --- STL -------------------------------------------------------------------------------------

_SOLID = re.compile(rb"^\s*solid(?:\s|$)")


def _read_stl(data: bytes) -> Mesh:
    if len(data) >= 84:
        (triangles,) = struct.unpack_from("<I", data, 80)
        end = 84 + triangles * 50
        # An exact size is binary even when the header starts with "solid" (some writers do that).
        if end == len(data) or (not _SOLID.match(data[:80]) and end < len(data)):
            if triangles == 0:
                raise MeshError("the STL has no triangles")
            records = np.frombuffer(data, dtype=np.uint8, count=triangles * 50, offset=84)
            corners = (
                records.reshape(triangles, 50)[:, 12:48].copy().view("<f4").reshape(-1, 3)
            ).astype(np.float32)
            vertices, numbers = _weld(corners)
            return _finish(vertices, numbers.reshape(-1, 3), "binary")
    if not _SOLID.match(data[:256]):
        raise MeshError("not an STL file")
    corners_list: list[tuple[float, float, float]] = []
    faces: list[tuple[int, int, int]] = []
    loop: list[int] | None = None
    solids = 0
    for raw in re.split(r"\r\n|\r|\n", data.decode("latin-1")):
        line = raw.strip()
        if not line:
            continue
        keyword = line.split(None, 1)[0].lower()
        if keyword == "solid":
            solids += 1
        elif keyword in ("endsolid", "facet", "endfacet"):
            continue
        elif keyword == "outer":
            loop = []
        elif keyword == "vertex":
            values = line.split()[1:]
            if loop is None or len(values) != 3:
                raise MeshError("invalid STL vertex")
            loop.append(len(corners_list))
            corners_list.append(tuple(_number(v) for v in values))  # type: ignore[arg-type]
        elif keyword == "endloop":
            if loop is None or len(loop) < 3:
                raise MeshError("invalid STL facet")
            faces.extend(_fan(loop))
            loop = None
        else:
            raise MeshError("invalid STL line")
    if solids == 0:
        raise MeshError("not an STL file")
    vertices, numbers = _weld(np.asarray(corners_list, dtype=np.float32).reshape(-1, 3))
    by_corner = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
    return _finish(vertices, numbers[by_corner].astype(np.uint32), "ascii")


def _number(text: str) -> float:
    try:
        return float(text)
    except ValueError:
        raise MeshError("invalid number") from None


# --- PLY -------------------------------------------------------------------------------------

_PLY_TYPES = {
    "char": "b", "int8": "b", "uchar": "B", "uint8": "B",
    "short": "h", "int16": "h", "ushort": "H", "uint16": "H",
    "int": "i", "int32": "i", "uint": "I", "uint32": "I",
    "float": "f", "float32": "f", "double": "d", "float64": "d",
}  # fmt: skip
"""PLY types as struct codes."""

_HEADER_END = re.compile(rb"(?:^|\n)end_header[ \t]*\r?\n")


@dataclass
class _Property:
    name: str
    code: str
    count: str | None = None
    """For a list: the code of its count; ``code`` is then its items'."""


@dataclass
class _Element:
    name: str
    count: int
    properties: list[_Property]


def _ply_header(data: bytes) -> tuple[str, list[_Element], int]:
    head = data[: 1024 * 1024]
    match = _HEADER_END.search(head)
    if not head.startswith(b"ply") or match is None:
        raise MeshError("not a PLY file")
    end = match.end()
    fmt: str | None = None
    elements: list[_Element] = []
    for line in re.split(r"\r?\n", head[:end].decode("latin-1"))[1:]:
        words = line.split()
        if not words or words[0] in ("comment", "obj_info", "end_header"):
            continue
        if words[0] == "format":
            if len(words) < 3 or words[1] not in (
                "ascii",
                "binary_little_endian",
                "binary_big_endian",
            ):
                raise MeshError("unknown PLY format")
            if words[2] != "1.0":
                raise MeshError("unknown PLY version")
            fmt = words[1]
        elif words[0] == "element":
            if len(words) < 3 or not words[2].isdigit():
                raise MeshError("invalid PLY element")
            elements.append(_Element(words[1], int(words[2]), []))
        elif words[0] == "property":
            if not elements:
                raise MeshError("a PLY property outside an element")
            if len(words) > 1 and words[1] == "list":
                count = _PLY_TYPES.get(words[2] if len(words) > 2 else "")
                code = _PLY_TYPES.get(words[3] if len(words) > 3 else "")
                if count is None or code is None or len(words) < 5 or count in "fd":
                    raise MeshError("invalid PLY list property")
                elements[-1].properties.append(_Property(words[4], code, count))
            else:
                code = _PLY_TYPES.get(words[1] if len(words) > 1 else "")
                if code is None or len(words) < 3:
                    raise MeshError("invalid PLY property")
                elements[-1].properties.append(_Property(words[2], code))
        else:
            raise MeshError("invalid PLY header line")
    if fmt is None:
        raise MeshError("the PLY header has no format")
    return fmt, elements, end


def _read_ply(data: bytes) -> Mesh:
    fmt, elements, end = _ply_header(data)
    vertex = next((e for e in elements if e.name == "vertex"), None)
    face = next((e for e in elements if e.name == "face"), None)
    if vertex is None:
        raise MeshError("the PLY has no vertices")
    if face is None or face.count == 0:
        raise MeshError("the PLY has no faces (a point cloud?)")
    if vertex.count > MAX_VERTICES:
        raise MeshError("the mesh has too many vertices")

    def scalar_index(name: str) -> int:
        return next(
            (i for i, p in enumerate(vertex.properties) if p.name == name and p.count is None), -1
        )

    axes = [scalar_index(name) for name in ("x", "y", "z")]
    if min(axes) < 0:
        raise MeshError("PLY vertices without x, y and z")
    channels = [scalar_index(name) for name in ("red", "green", "blue")]
    coloured = min(channels) >= 0
    corners_at = next(
        (
            i
            for i, p in enumerate(face.properties)
            if p.count is not None and p.name in ("vertex_indices", "vertex_index")
        ),
        -1,
    )
    if corners_at < 0:
        raise MeshError("PLY faces without vertex_indices")

    positions = np.zeros((vertex.count, 3), dtype=np.float32)
    colors = np.zeros((vertex.count, 3), dtype=np.uint8) if coloured else None
    faces: list[tuple[int, int, int]] = []
    read = _ascii_reader(data, end) if fmt == "ascii" else _binary_reader(data, end, fmt)

    def colour(code: str, value: float) -> int:
        if code in "fd":
            return round(min(1.0, max(0.0, value)) * 255)
        return int(value) if code == "B" else round(min(255.0, max(0.0, value)))

    for element in elements:
        for item in range(element.count):
            for index, prop in enumerate(element.properties):
                if prop.count is not None:
                    length = read(prop.count)
                    if length != int(length) or length < 0:
                        raise MeshError("invalid PLY list")
                    values = [read(prop.code) for _ in range(int(length))]
                    if element is face and index == corners_at:
                        if len(values) < 3:
                            raise MeshError("a PLY face has fewer than three vertices")
                        if any(v != int(v) or v < 0 for v in values):
                            raise MeshError("invalid PLY face")
                        faces.extend(_fan([int(v) for v in values]))
                    continue
                value = read(prop.code)
                if element is not vertex:
                    continue
                if index in axes:
                    positions[item, axes.index(index)] = value
                if colors is not None and index in channels:
                    colors[item, channels.index(index)] = colour(prop.code, value)
    return _finish(
        positions,
        np.asarray(faces, dtype=np.uint32).reshape(-1, 3),
        "ascii" if fmt == "ascii" else "binary",
        colors,
    )


def _ascii_reader(data: bytes, start: int):  # type: ignore[no-untyped-def]
    numbers = iter(data[start:].split())

    def read(code: str) -> float:
        word = next(numbers, None)
        if word is None:
            raise MeshError("the PLY data is truncated")
        return _number(word.decode("latin-1"))

    return read


def _binary_reader(data: bytes, start: int, fmt: str):  # type: ignore[no-untyped-def]
    order = "<" if fmt == "binary_little_endian" else ">"
    at = start

    def read(code: str) -> float:
        nonlocal at
        size = struct.calcsize(code)
        if at + size > len(data):
            raise MeshError("the PLY data is truncated")
        (value,) = struct.unpack_from(order + code, data, at)
        at += size
        return float(value)

    return read


# --- OBJ -------------------------------------------------------------------------------------


def _read_obj(data: bytes) -> Mesh:
    positions: list[tuple[float, float, float]] = []
    rgb: list[tuple[int, int, int]] = []
    coloured = True
    faces: list[tuple[int, int, int]] = []
    pending = ""
    for raw in re.split(r"\r\n|\r|\n", data.decode("latin-1")):
        line = pending + raw
        pending = ""
        if line.endswith("\\"):
            pending = line[:-1] + " "
            continue
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        keyword = line.split(None, 1)[0]
        rest = line[len(keyword) :].strip()
        if keyword == "v":
            values = [_number(v) for v in rest.split()]
            if len(values) < 3:
                raise MeshError("invalid OBJ vertex")
            positions.append((values[0], values[1], values[2]))
            if len(values) == 6:
                rgb.append(
                    tuple(round(min(1.0, max(0.0, v)) * 255) for v in values[3:])  # type: ignore[arg-type]
                )
            else:
                coloured = False
        elif keyword == "f":
            corners = []
            for corner in rest.split():
                value = _number(corner.split("/", 1)[0])
                if not value.is_integer() or value == 0:
                    raise MeshError("invalid OBJ face")
                index = int(value)
                # Negative indices count back from the last vertex so far.
                corners.append(index - 1 if index > 0 else len(positions) + index)
            if len(corners) < 3 or any(i < 0 or i >= len(positions) for i in corners):
                raise MeshError("invalid OBJ face")
            faces.extend(_fan(corners))
    colors = np.asarray(rgb, dtype=np.uint8).reshape(-1, 3) if coloured and rgb else None
    return _finish(
        np.asarray(positions, dtype=np.float32).reshape(-1, 3),
        np.asarray(faces, dtype=np.uint32).reshape(-1, 3),
        "ascii",
        colors,
    )
