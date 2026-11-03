// Writes the shared mesh vectors to specs/geometry/vectors/mesh-v1.json: small STL, PLY and OBJ
// files with the vertices and triangles this package's reader makes of them, numbered as
// `MeshAssetStructure` defines (`data/entity-meta-v1`). The Python processor SDK
// (`yggdrasil_processor.meshes`) reads the same files and must agree, since `mesh` selectors
// name vertices by these numbers.
import { writeFileSync } from "node:fs";
import { type MeshFormat, readMesh } from "../src/mesh/read.ts";

const OUT = new URL("../../../specs/geometry/vectors/mesh-v1.json", import.meta.url);
const text = (value: string) => new TextEncoder().encode(value);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** A binary STL of `triangles` (three corners each), with `header` (padded to 80 bytes). */
function binaryStl(triangles: number[][][], header = "binary"): Uint8Array {
  const bytes = new Uint8Array(84 + triangles.length * 50);
  const view = new DataView(bytes.buffer);
  bytes.set(text(header).subarray(0, 80));
  view.setUint32(80, triangles.length, true);
  triangles.forEach((corners, t) => {
    corners.forEach((corner, c) => {
      corner.forEach((value, axis) => {
        view.setFloat32(84 + t * 50 + 12 + c * 12 + axis * 4, value, true);
      });
    });
  });
  return bytes;
}

/** A big-endian binary PLY: float64 positions, an unused property, int8-counted int32 faces. */
function bigEndianPly(): Uint8Array {
  const head = text(
    "ply\nformat binary_big_endian 1.0\ncomment made by the vector generator\n" +
      "element vertex 4\nproperty double x\nproperty double y\nproperty double z\n" +
      "property float confidence\nelement face 1\nproperty list uchar int vertex_indices\n" +
      "element edge 1\nproperty int a\nproperty int b\nend_header\n",
  );
  const vertices = [
    [0, 0, 0],
    [10.25, 0, 0],
    [10.25, 5.5, -0],
    [0, 5.5, 1e-7],
  ];
  const size = head.length + vertices.length * (24 + 4) + (1 + 4 * 4) + 8;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes.set(head);
  let at = head.length;
  for (const vertex of vertices) {
    for (const value of vertex) {
      view.setFloat64(at, value, false);
      at += 8;
    }
    view.setFloat32(at, 0.5, false);
    at += 4;
  }
  view.setUint8(at, 4);
  at += 1;
  for (const index of [0, 1, 2, 3]) {
    view.setInt32(at, index, false);
    at += 4;
  }
  view.setInt32(at, 0, false);
  view.setInt32(at + 4, 2, false);
  return bytes;
}

const square = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
];
const [a, b, c, d] = square as [number[], number[], number[], number[]];

const files: { name: string; format: MeshFormat; bytes: Uint8Array }[] = [
  {
    // Two triangles sharing an edge; one corner written as −0, the same position as 0; a
    // header that starts with "solid", binary all the same since its size is exact.
    name: "binary STL, shared corners and -0",
    format: "stl",
    bytes: binaryStl(
      [
        [a, b, c],
        [[-0, 0, -0], c, d],
        [b, [2, 0.1, 0], c],
      ],
      "solid but binary",
    ),
  },
  {
    name: "ASCII STL with a quadrilateral loop, CRLF",
    format: "stl",
    bytes: text(
      "solid quad\r\n facet normal 0 0 1\r\n  outer loop\r\n   vertex 0 0 0\r\n   vertex 1 0 0\r\n" +
        "   vertex 1 1 0\r\n   vertex 0 1 0\r\n  endloop\r\n endfacet\r\n" +
        " facet normal 0 0 1\r\n  outer loop\r\n   vertex 1 0 0\r\n   vertex 2 0 0\r\n" +
        "   vertex 1.0000001 1 0\r\n  endloop\r\n endfacet\r\nendsolid quad\r\n",
    ),
  },
  {
    name: "ASCII PLY with colours and a quadrilateral",
    format: "ply",
    bytes: text(
      "ply\nformat ascii 1.0\nelement vertex 5\nproperty float x\nproperty float y\n" +
        "property float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\n" +
        "element face 2\nproperty list uchar int vertex_indices\nend_header\n" +
        "0 0 0 255 0 0\n1 0 0 0 255 0\n1 1 0 0 0 255\n0 1 0 10 20 30\n0.5 0.5 1 1 2 3\n" +
        "4 0 1 2 3\n3 3 2 4\n",
    ),
  },
  { name: "big-endian binary PLY, float64, extra element", format: "ply", bytes: bigEndianPly() },
  {
    name: "OBJ with colours, texture and normal indices, negative indices, a continued line",
    format: "obj",
    bytes: text(
      "# a comment\nmtllib unused.mtl\nv 0 0 0 1 0 0\nv 1 0 0 0 1 0\nv 1 1 0 0 0 1\n" +
        "v 0 1 \\\n0 0.5 0.5 0.5\nvt 0 0\nvn 0 0 1\nf 1/1/1 2/1/1 3/1/1 4/1/1\n" +
        "v 2 0 0 1 1 1\nf -1 -4 -3 # the last vertex, then the second and third\n",
    ),
  },
];

const vectors = files.map(({ name, format, bytes }) => {
  const mesh = readMesh(bytes, format);
  return {
    name,
    format,
    file: base64(bytes),
    encoding: mesh.encoding,
    vertices: Array.from(mesh.positions),
    faces: Array.from(mesh.faces),
    ...(mesh.colors && { colors: Array.from(mesh.colors) }),
  };
});

writeFileSync(
  OUT,
  `${JSON.stringify(
    {
      description:
        "Surface meshes and what they read as (data/entity-meta-v1 MeshAssetStructure): vertices as x, y, z float32 values in their numbering, faces as three vertex numbers each, colours as red, green, blue 0-255. Written by packages/deid/scripts/gen-mesh-vectors.ts; the Python processor SDK checks it reads the same.",
      vectors,
    },
    null,
    2,
  )}\n`,
);
