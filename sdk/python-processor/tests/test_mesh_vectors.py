"""The shared mesh vectors (specs/geometry/vectors/mesh-v1.json), which the web app's reader
(packages/deid/src/mesh/read.ts) wrote: the same vertices, in the same numbering, the same
triangles and colours."""

import base64
import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from yggdrasil_processor.meshes import MeshError, read_mesh

VECTORS = json.loads(
    (Path(__file__).parents[3] / "specs/geometry/vectors/mesh-v1.json").read_text()
)["vectors"]


@pytest.mark.parametrize("vector", VECTORS, ids=[v["name"] for v in VECTORS])
def test_reads_as_the_web_app_does(vector: dict[str, Any]) -> None:
    mesh = read_mesh(base64.b64decode(vector["file"]), vector["format"])
    assert mesh.encoding == vector["encoding"]
    expected = np.asarray(vector["vertices"], dtype=np.float32).reshape(-1, 3)
    assert mesh.vertices.dtype == np.float32
    assert np.array_equal(mesh.vertices, expected)
    assert mesh.faces.reshape(-1).tolist() == vector["faces"]
    if "colors" in vector:
        assert mesh.colors is not None and mesh.colors.reshape(-1).tolist() == vector["colors"]
    else:
        assert mesh.colors is None


@pytest.mark.parametrize(
    ("data", "fmt"),
    [
        (b"solid nothing\nendsolid\n", "stl"),
        (b"ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nend_header\n", "ply"),
        (b"v 0 0 0\nv 1 0 0\nf 1 2 3\n", "obj"),
        (b"not a mesh at all", "stl"),
        (b"v 0 0 0", "gltf"),
    ],
)
def test_refuses_what_is_not_a_mesh(data: bytes, fmt: str) -> None:
    with pytest.raises(MeshError):
        read_mesh(data, fmt)
