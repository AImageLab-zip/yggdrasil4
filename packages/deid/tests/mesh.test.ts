import { describe, expect, it } from "vitest";
import { DeidError, deidentifyMesh } from "../src/index.ts";
import { meshFormat, readMesh } from "../src/mesh/index.ts";

const text = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

/** Two triangles of a unit square, sharing an edge (four distinct positions, six corners). */
const SQUARE: [number, number, number][][] = [
  [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ],
  [
    [0, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
  ],
];

function binaryStl(triangles: [number, number, number][][], header = "", trailing = 0) {
  const bytes = new Uint8Array(84 + triangles.length * 50 + trailing);
  bytes.set(text(header).subarray(0, 80));
  const view = new DataView(bytes.buffer);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((corners, t) => {
    corners.forEach((corner, c) => {
      corner.forEach((value, axis) => {
        view.setFloat32(84 + t * 50 + 12 + c * 12 + axis * 4, value, true);
      });
    });
    view.setUint16(84 + t * 50 + 48, 7, true);
  });
  if (trailing) bytes.fill(0x41, 84 + triangles.length * 50);
  return bytes;
}

function asciiStl(name: string) {
  const facets = SQUARE.map(
    (corners) =>
      `  facet normal 0 0 1\n    outer loop\n${corners
        .map((corner) => `      vertex ${corner.join(" ")}\n`)
        .join("")}    endloop\n  endfacet\n`,
  ).join("");
  return text(`solid ${name}\n${facets}endsolid ${name}\n`);
}

function binaryPly(little: boolean) {
  const header = text(
    `ply\nformat binary_${little ? "little" : "big"}_endian 1.0\ncomment Scanned for Mario Rossi\n` +
      "obj_info scanner 1234\nelement vertex 4\nproperty float x\nproperty float y\n" +
      "property float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\n" +
      "element face 1\nproperty list uchar int vertex_indices\nelement extra 1\n" +
      "property list uchar uchar codes\nend_header\n",
  );
  const data = new Uint8Array(4 * 15 + 1 + 16 + 1 + 2 + 5);
  const view = new DataView(data.buffer);
  const square = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
  ];
  let at = 0;
  for (const [i, point] of square.entries()) {
    for (const value of point) {
      view.setFloat32(at, value, little);
      at += 4;
    }
    data.set([i * 60, 100, 200], at);
    at += 3;
  }
  view.setUint8(at++, 4);
  for (const index of [0, 1, 2, 3]) {
    view.setInt32(at, index, little);
    at += 4;
  }
  view.setUint8(at++, 2);
  data.set([9, 9], at);
  at += 2;
  data.fill(0x42, at);
  const out = new Uint8Array(header.length + data.length);
  out.set(header);
  out.set(data, header.length);
  return out;
}

const OBJ = text(
  "# Exported for Mario Rossi, 1956-03-12\nmtllib rossi.mtl\no Rossi_upper_jaw\n" +
    "v 0 0 0\nv 1 0 0\nv 1 1 0 # corner\nv 0 1 0\nvn 0 0 1\ng gingiva\nusemtl pink\n" +
    "s off\nf 1//1 2//1 3//1 4//1\ncall other.obj\nf -4 -3 \\\n -1\n",
);

describe("readMesh", () => {
  it("welds an STL's repeated corners in order of first appearance", () => {
    const mesh = readMesh(binaryStl(SQUARE), "stl");
    expect(Array.from(mesh.positions)).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    expect(Array.from(mesh.faces)).toEqual([0, 1, 2, 0, 2, 3]);
    expect(mesh.encoding).toBe("binary");
    // ASCII gives the same numbering.
    const fromText = readMesh(asciiStl("x"), "stl");
    expect(Array.from(fromText.positions)).toEqual(Array.from(mesh.positions));
    expect(Array.from(fromText.faces)).toEqual(Array.from(mesh.faces));
    expect(fromText.encoding).toBe("ascii");
  });

  it("counts −0 as 0 and keeps distinct floats apart", () => {
    const mesh = readMesh(
      binaryStl([
        [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
        ],
        [
          [-0, 0, 0],
          [1.0000001, 0, 0],
          [0, 1, 0],
        ],
      ]),
      "stl",
    );
    expect(mesh.positions.length / 3).toBe(4);
    expect(Array.from(mesh.faces)).toEqual([0, 1, 2, 0, 3, 2]);
  });

  it("reads a binary STL whose header starts with solid by its exact size", () => {
    const mesh = readMesh(binaryStl(SQUARE, "solid made by a CAD program"), "stl");
    expect(mesh.faces.length).toBe(6);
    expect(mesh.encoding).toBe("binary");
  });

  it("welds many vertices through the table's growth", () => {
    const triangles: [number, number, number][][] = [];
    for (let i = 0; i < 2000; i++) {
      triangles.push([
        [i, 0, 0],
        [i + 1, 0, 0],
        [i, 1, 0],
      ]);
    }
    const mesh = readMesh(binaryStl(triangles), "stl");
    // Each triangle adds two positions after the first, which adds three.
    expect(mesh.positions.length / 3).toBe(4001);
    expect(mesh.faces[3]).toBe(1);
  });

  it("reads PLY in both byte orders and ASCII, with colours and polygons as fans", () => {
    for (const little of [true, false]) {
      const mesh = readMesh(binaryPly(little), "ply");
      expect(Array.from(mesh.positions)).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
      expect(Array.from(mesh.faces)).toEqual([0, 1, 2, 0, 2, 3]);
      expect(Array.from(mesh.colors ?? [])).toEqual([
        0, 100, 200, 60, 100, 200, 120, 100, 200, 180, 100, 200,
      ]);
    }
    const ascii = readMesh(
      text(
        "ply\nformat ascii 1.0\nelement vertex 3\nproperty double x\nproperty double y\n" +
          "property double z\nelement face 1\nproperty list uchar uint vertex_index\nend_header\n" +
          "0 0 0\n2 0 0\n0 2 1.5\n3 0 1 2\n",
      ),
      "ply",
    );
    expect(Array.from(ascii.positions)).toEqual([0, 0, 0, 2, 0, 0, 0, 2, 1.5]);
    expect(ascii.colors).toBeUndefined();
    expect(ascii.encoding).toBe("ascii");
  });

  it("reads OBJ quads, negative indices, line continuations and vertex colours", () => {
    const mesh = readMesh(OBJ, "obj");
    expect(mesh.positions.length / 3).toBe(4);
    expect(Array.from(mesh.faces)).toEqual([0, 1, 2, 0, 2, 3, 0, 1, 3]);
    const coloured = readMesh(
      text("v 0 0 0 1 0 0\nv 1 0 0 0 1 0\nv 0 1 0 0 0 1\nf 1 2 3\n"),
      "obj",
    );
    expect(Array.from(coloured.colors ?? [])).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255]);
  });

  it("refuses point clouds, faces out of range and files that are not meshes", () => {
    const cloud = text(
      "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\n" +
        "property float z\nend_header\n0 0 0\n1 0 0\n0 1 0\n",
    );
    expect(() => readMesh(cloud, "ply")).toThrow(DeidError);
    expect(() => readMesh(text("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 4\n"), "obj")).toThrow(
      /vertex|face/i,
    );
    expect(() => readMesh(text("not a mesh at all"), "stl")).toThrow(DeidError);
    expect(() => readMesh(binaryStl(SQUARE).subarray(0, 120), "stl")).toThrow(DeidError);
    expect(() => readMesh(text("v 0 0 nan\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"), "obj")).toThrow(
      DeidError,
    );
  });

  it("knows the formats by name and signature", () => {
    expect(meshFormat("scan.STL", new Uint8Array(4))).toBe("stl");
    expect(meshFormat("x.bin", text("ply\nformat"))).toBe("ply");
    expect(meshFormat("model.obj", text("# x"))).toBe("obj");
    expect(meshFormat("model.txt", text("# x"))).toBeUndefined();
  });
});

describe("deidentifyMesh", () => {
  it("zeroes a binary STL's header and drops what follows its triangles", () => {
    const input = binaryStl(SQUARE, "Exported for Mario Rossi", 32);
    const result = deidentifyMesh(input, "stl");
    expect(result.bytes.length).toBe(84 + 2 * 50);
    expect(result.bytes.subarray(0, 80).every((byte) => byte === 0)).toBe(true);
    expect(result.bytes.subarray(84)).toEqual(input.subarray(84, 184));
    expect(result.changes).toEqual([
      { field: "header", action: "Z" },
      { field: "trailing data", action: "X" },
    ]);
    expect(result.riskFlags).toEqual(["surface"]);
    expect(result.mesh).toEqual({
      vertices: 4,
      faces: 2,
      min: [0, 0, 0],
      max: [1, 1, 0],
      encoding: "binary",
    });
    // Again: nothing more to change.
    const again = deidentifyMesh(result.bytes, "stl");
    expect(again.bytes).toEqual(result.bytes);
    expect(again.changes).toEqual([]);
  });

  it("removes an ASCII STL's solid names", () => {
    const result = deidentifyMesh(asciiStl("Rossi Mario"), "stl");
    const out = decode(result.bytes);
    expect(out).not.toContain("Rossi");
    expect(out.startsWith("solid\n")).toBe(true);
    expect(out).toContain("endsolid");
    expect(result.changes).toEqual([{ field: "solid name", action: "X" }]);
    expect(result.mesh.faces).toBe(2);
  });

  it("removes PLY comments and object information, keeping the data as it was", () => {
    for (const little of [true, false]) {
      const input = binaryPly(little);
      const result = deidentifyMesh(input, "ply");
      const out = decode(result.bytes);
      expect(out).not.toContain("Rossi");
      expect(out).not.toContain("scanner");
      expect(result.changes).toEqual([
        { field: "comment", action: "X" },
        { field: "obj_info", action: "X" },
        { field: "trailing data", action: "X" },
      ]);
      const headerEnd = out.indexOf("end_header\n") + "end_header\n".length;
      const inputEnd = decode(input).indexOf("end_header\n") + "end_header\n".length;
      expect(result.bytes.subarray(headerEnd)).toEqual(input.subarray(inputEnd, input.length - 5));
      expect(result.mesh).toMatchObject({ vertices: 4, faces: 2, colors: true });
      expect(deidentifyMesh(result.bytes, "ply").bytes).toEqual(result.bytes);
    }
  });

  it("keeps only an OBJ's geometry statements", () => {
    const result = deidentifyMesh(OBJ, "obj");
    const out = decode(result.bytes);
    expect(out).toBe(
      "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvn 0 0 1\ns off\nf 1//1 2//1 3//1 4//1\nf -4 -3 -1\n",
    );
    expect(result.changes.map(({ field }) => field)).toEqual([
      "comment",
      "mtllib",
      "o",
      "g",
      "usemtl",
      "call",
    ]);
    expect(result.mesh).toMatchObject({ vertices: 4, faces: 3, encoding: "ascii" });
    // An unknown statement is listed without its keyword, which could be anything.
    const odd = deidentifyMesh(text("MarioRossi 1\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"), "obj");
    expect(odd.changes).toEqual([{ field: "other statements", action: "X" }]);
  });

  it("refuses text other than ASCII where it would stay", () => {
    expect(() => deidentifyMesh(text("v 0 0 0\nv 1 0 0\nv 0 1 0\ns é\nf 1 2 3\n"), "obj")).toThrow(
      DeidError,
    );
  });
});
