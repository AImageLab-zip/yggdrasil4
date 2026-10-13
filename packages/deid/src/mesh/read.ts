/**
 * Surface meshes (WP-90): STL (binary and ASCII), PLY (ASCII and binary, either byte order) and
 * Wavefront OBJ, read into one form for ingest and viewers, with no mesh library. The numbering of
 * vertices is the contract's (`data/entity-meta-v1` `MeshAssetStructure`), since `mesh` selectors
 * name vertices by index: PLY and OBJ vertices in file order; STL, which repeats a vertex in every
 * triangle using it, one vertex per distinct position in order of first appearance. Faces are
 * triangles: polygons are split into fans from their first vertex, in file order.
 */
import type { MeshAssetStructure } from "@yggdrasil/specs";
import { latin1 } from "../bytes.ts";
import { DeidError } from "../errors.ts";

export type MeshFormat = "stl" | "ply" | "obj";

/** A mesh as viewers draw it. */
export interface Mesh {
  /** x, y, z of each vertex. */
  readonly positions: Float32Array;
  /** The three vertex indices of each triangle. */
  readonly faces: Uint32Array;
  /** Red, green and blue (0–255) of each vertex, when the file gives every vertex one. */
  readonly colors?: Uint8Array;
  readonly encoding: "ascii" | "binary";
}

/** At most this many vertices: indices must fit below 2³² − 1 (`VertexSet` items). */
export const MAX_VERTICES = 2 ** 32 - 2;

export const invalidMesh = (message: string) => new DeidError("format", message);

/** The format of a mesh file by its name and first bytes, if it is one. */
export function meshFormat(name: string, head: Uint8Array): MeshFormat | undefined {
  if (latin1(head.subarray(0, 4)) === "ply\n" || latin1(head.subarray(0, 5)) === "ply\r\n") {
    return "ply";
  }
  if (/\.stl$/i.test(name)) return "stl";
  if (/\.obj$/i.test(name)) return "obj";
  return undefined;
}

/** Reads a mesh file. Throws `DeidError("format")` on a file that is not a mesh this reads. */
export function readMesh(bytes: Uint8Array, format: MeshFormat): Mesh {
  switch (format) {
    case "stl":
      return readStl(bytes).mesh;
    case "ply":
      return readPly(bytes).mesh;
    case "obj":
      return readObj(bytes).mesh;
  }
}

/** The asset metadata of a mesh (`MeshAssetStructure`). */
export function meshStructure(mesh: Mesh): MeshAssetStructure {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const { positions } = mesh;
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[i + axis] as number;
      if (value < (min[axis] as number)) min[axis] = value;
      if (value > (max[axis] as number)) max[axis] = value;
    }
  }
  return {
    vertices: positions.length / 3,
    faces: mesh.faces.length / 3,
    min,
    max,
    ...(mesh.colors && { colors: true }),
    encoding: mesh.encoding,
  };
}

// --- Building ------------------------------------------------------------------------------------

/** Growable typed arrays. */
class Floats {
  data: Float32Array;
  length = 0;
  constructor(capacity = 1024) {
    this.data = new Float32Array(Math.max(capacity, 16));
  }
  push(value: number) {
    if (this.length === this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = value;
  }
  done(): Float32Array {
    return this.data.slice(0, this.length);
  }
}

class Indices {
  data: Uint32Array;
  length = 0;
  constructor(capacity = 1024) {
    this.data = new Uint32Array(Math.max(capacity, 16));
  }
  push(value: number) {
    if (this.length === this.data.length) {
      const next = new Uint32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = value;
  }
  done(): Uint32Array {
    return this.data.slice(0, this.length);
  }
}

/** Adds polygon `corners` as a fan of triangles from its first vertex. */
function fan(faces: Indices, corners: readonly number[]) {
  const [first] = corners;
  if (first === undefined) return;
  for (let i = 1; i + 1 < corners.length; i++) {
    faces.push(first);
    faces.push(corners[i] as number);
    faces.push(corners[i + 1] as number);
  }
}

function finish(
  positions: Float32Array,
  faces: Uint32Array,
  encoding: Mesh["encoding"],
  colors?: Uint8Array,
): Mesh {
  const vertices = positions.length / 3;
  if (vertices < 3) throw invalidMesh("The mesh has fewer than three vertices");
  if (vertices > MAX_VERTICES) throw invalidMesh("The mesh has too many vertices");
  if (faces.length === 0) throw invalidMesh("The mesh has no faces (a point cloud?)");
  for (const value of positions) {
    if (!Number.isFinite(value)) throw invalidMesh("A vertex coordinate is not a finite number");
  }
  for (const index of faces) {
    if (index >= vertices) throw invalidMesh("A face names a vertex the mesh does not have");
  }
  return { positions, faces, ...(colors && { colors }), encoding };
}

/**
 * Distinct positions, by their three 32-bit floats (−0 counted as 0), numbered in order of first
 * appearance: an open-addressing table of vertex numbers.
 */
class Welder {
  private table: Int32Array;
  private mask: number;
  readonly positions: Floats;
  private readonly scratch = new Float32Array(3);
  private readonly scratchBits = new Uint32Array(this.scratch.buffer);
  /** The positions' bits, viewed again whenever the positions grow into a new buffer. */
  private view: Uint32Array = new Uint32Array(0);
  private viewOf: Float32Array | null = null;
  count = 0;

  constructor(expected: number) {
    const size = 2 ** Math.ceil(Math.log2(Math.max(64, expected * 2)));
    this.table = new Int32Array(size).fill(-1);
    this.mask = size - 1;
    this.positions = new Floats(expected * 3);
  }

  private bits(): Uint32Array {
    if (this.viewOf !== this.positions.data) {
      this.viewOf = this.positions.data;
      this.view = new Uint32Array(this.viewOf.buffer);
    }
    return this.view;
  }

  /** The number of the vertex at `x`, `y`, `z` (rounded to 32-bit floats). */
  vertex(x: number, y: number, z: number): number {
    const s = this.scratch;
    // −0 is the same position as 0.
    s[0] = x === 0 ? 0 : x;
    s[1] = y === 0 ? 0 : y;
    s[2] = z === 0 ? 0 : z;
    const [a = 0, b = 0, c = 0] = this.scratchBits;
    const bits = this.bits();
    let slot = hash(a, b, c) & this.mask;
    for (;;) {
      const found = this.table[slot] as number;
      if (found < 0) break;
      const at = found * 3;
      if (bits[at] === a && bits[at + 1] === b && bits[at + 2] === c) return found;
      slot = (slot + 1) & this.mask;
    }
    const index = this.count++;
    this.table[slot] = index;
    this.positions.push(s[0] as number);
    this.positions.push(s[1] as number);
    this.positions.push(s[2] as number);
    if (this.count * 2 > this.table.length) this.grow();
    return index;
  }

  private grow() {
    const size = this.table.length * 2;
    const table = new Int32Array(size).fill(-1);
    const mask = size - 1;
    const bits = this.bits();
    for (let index = 0; index < this.count; index++) {
      const at = index * 3;
      let slot = hash(bits[at] as number, bits[at + 1] as number, bits[at + 2] as number) & mask;
      while ((table[slot] as number) >= 0) slot = (slot + 1) & mask;
      table[slot] = index;
    }
    this.table = table;
    this.mask = mask;
  }
}

const hash = (a: number, b: number, c: number) =>
  Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791);

// --- STL -----------------------------------------------------------------------------------------

/** Where a binary STL's data ends, or undefined when the file is ASCII. */
export function stlLayout(
  bytes: Uint8Array,
): { kind: "binary"; triangles: number; end: number } | { kind: "ascii" } {
  if (bytes.length >= 84) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const triangles = view.getUint32(80, true);
    const end = 84 + triangles * 50;
    // An exact size is binary even when the header starts with "solid" (some writers do that).
    if (end === bytes.length) return { kind: "binary", triangles, end };
    if (!/^\s*solid(?:\s|$)/.test(latin1(bytes.subarray(0, 80))) && end < bytes.length) {
      return { kind: "binary", triangles, end };
    }
  }
  if (/^\s*solid(?:\s|$)/.test(latin1(bytes.subarray(0, Math.min(bytes.length, 256))))) {
    return { kind: "ascii" };
  }
  throw invalidMesh("Not an STL file");
}

export function readStl(bytes: Uint8Array): { mesh: Mesh; end: number } {
  const layout = stlLayout(bytes);
  if (layout.kind === "binary") {
    const { triangles, end } = layout;
    if (triangles === 0) throw invalidMesh("The STL has no triangles");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const welder = new Welder(Math.ceil(triangles / 2));
    const faces = new Uint32Array(triangles * 3);
    for (let t = 0; t < triangles; t++) {
      const at = 84 + t * 50 + 12;
      for (let corner = 0; corner < 3; corner++) {
        const p = at + corner * 12;
        faces[t * 3 + corner] = welder.vertex(
          view.getFloat32(p, true),
          view.getFloat32(p + 4, true),
          view.getFloat32(p + 8, true),
        );
      }
    }
    return { mesh: finish(welder.positions.done(), faces, "binary"), end };
  }
  const welder = new Welder(1024);
  const faces = new Indices();
  let loop: number[] | null = null;
  let solids = 0;
  for (const raw of latin1(bytes).split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    const [keyword = ""] = line.split(/\s+/, 1);
    switch (keyword.toLowerCase()) {
      case "solid":
        solids++;
        break;
      case "endsolid":
      case "facet":
      case "endfacet":
        break;
      case "outer":
        loop = [];
        break;
      case "vertex": {
        const values = line.split(/\s+/).slice(1).map(Number);
        if (!loop || values.length !== 3) throw invalidMesh("Invalid STL vertex");
        loop.push(welder.vertex(values[0] as number, values[1] as number, values[2] as number));
        break;
      }
      case "endloop":
        if (!loop || loop.length < 3) throw invalidMesh("Invalid STL facet");
        fan(faces, loop);
        loop = null;
        break;
      default:
        throw invalidMesh("Invalid STL line");
    }
  }
  if (solids === 0) throw invalidMesh("Not an STL file");
  return { mesh: finish(welder.positions.done(), faces.done(), "ascii"), end: bytes.length };
}

// --- PLY -----------------------------------------------------------------------------------------

type PlyType = "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "float32" | "float64";

const PLY_TYPES: Readonly<Record<string, PlyType>> = {
  char: "int8",
  int8: "int8",
  uchar: "uint8",
  uint8: "uint8",
  short: "int16",
  int16: "int16",
  ushort: "uint16",
  uint16: "uint16",
  int: "int32",
  int32: "int32",
  uint: "uint32",
  uint32: "uint32",
  float: "float32",
  float32: "float32",
  double: "float64",
  float64: "float64",
};

const SIZES: Readonly<Record<PlyType, number>> = {
  int8: 1,
  uint8: 1,
  int16: 2,
  uint16: 2,
  int32: 4,
  uint32: 4,
  float32: 4,
  float64: 8,
};

interface PlyProperty {
  readonly name: string;
  readonly type: PlyType;
  /** For a list: the type of its count; `type` is then its items'. */
  readonly count?: PlyType;
}

interface PlyElement {
  readonly name: string;
  readonly count: number;
  readonly properties: PlyProperty[];
}

export interface PlyHeader {
  readonly format: "ascii" | "binary_little_endian" | "binary_big_endian";
  readonly elements: readonly PlyElement[];
  /** The header's lines, without their line ends. */
  readonly lines: readonly string[];
  /** Where the data starts. */
  readonly end: number;
}

/** Reads a PLY header (it ends with `end_header` and its line end). */
export function plyHeader(bytes: Uint8Array): PlyHeader {
  const text = latin1(bytes.subarray(0, Math.min(bytes.length, 1024 * 1024)));
  const match = /(?:^|\n)end_header[ \t]*\r?\n/.exec(text);
  if (!text.startsWith("ply") || !match) throw invalidMesh("Not a PLY file");
  const end = match.index + match[0].length;
  const lines = text
    .slice(0, end)
    .split(/\r?\n/)
    .filter((line, index, all) => index < all.length - 1 || line !== "");
  let format: PlyHeader["format"] | undefined;
  const elements: PlyElement[] = [];
  for (const line of lines.slice(1)) {
    const words = line.trim().split(/\s+/);
    switch (words[0]) {
      case "format":
        if (
          words[1] !== "ascii" &&
          words[1] !== "binary_little_endian" &&
          words[1] !== "binary_big_endian"
        ) {
          throw invalidMesh("Unknown PLY format");
        }
        if (words[2] !== "1.0") throw invalidMesh("Unknown PLY version");
        format = words[1];
        break;
      case "element": {
        const count = Number(words[2]);
        if (!words[1] || !Number.isSafeInteger(count) || count < 0) {
          throw invalidMesh("Invalid PLY element");
        }
        elements.push({ name: words[1], count, properties: [] });
        break;
      }
      case "property": {
        const element = elements.at(-1);
        if (!element) throw invalidMesh("A PLY property outside an element");
        if (words[1] === "list") {
          const count = PLY_TYPES[words[2] ?? ""];
          const type = PLY_TYPES[words[3] ?? ""];
          if (!count || !type || !words[4] || count.startsWith("float")) {
            throw invalidMesh("Invalid PLY list property");
          }
          element.properties.push({ name: words[4], type, count });
        } else {
          const type = PLY_TYPES[words[1] ?? ""];
          if (!type || !words[2]) throw invalidMesh("Invalid PLY property");
          element.properties.push({ name: words[2], type });
        }
        break;
      }
      case "comment":
      case "obj_info":
      case "end_header":
      case "":
        break;
      default:
        throw invalidMesh("Invalid PLY header line");
    }
  }
  if (!format) throw invalidMesh("The PLY header has no format");
  return { format, elements, lines, end };
}

/** Reads a PLY file; `end` is where its data ends. */
export function readPly(bytes: Uint8Array): { mesh: Mesh; header: PlyHeader; end: number } {
  const header = plyHeader(bytes);
  const vertex = header.elements.find((element) => element.name === "vertex");
  const face = header.elements.find((element) => element.name === "face");
  if (!vertex) throw invalidMesh("The PLY has no vertices");
  if (!face?.count) throw invalidMesh("The PLY has no faces (a point cloud?)");
  if (vertex.count > MAX_VERTICES) throw invalidMesh("The mesh has too many vertices");
  const axes = ["x", "y", "z"].map((name) =>
    vertex.properties.findIndex((property) => property.name === name && !property.count),
  );
  if (axes.some((index) => index < 0)) throw invalidMesh("PLY vertices without x, y and z");
  const channels = ["red", "green", "blue"].map((name) =>
    vertex.properties.findIndex((property) => property.name === name && !property.count),
  );
  const coloured = channels.every((index) => index >= 0);
  const corners = face.properties.findIndex(
    (property) =>
      property.count !== undefined &&
      (property.name === "vertex_indices" || property.name === "vertex_index"),
  );
  if (corners < 0) throw invalidMesh("PLY faces without vertex_indices");

  const positions = new Float32Array(vertex.count * 3);
  const colors = coloured ? new Uint8Array(vertex.count * 3) : undefined;
  const faces = new Indices(face.count * 3);
  const values = header.format === "ascii" ? asciiValues(bytes, header.end) : undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = header.format === "binary_little_endian";
  let at = header.end;

  const scalar = (type: PlyType): number => {
    if (values) {
      const value = values.next();
      if (value === undefined) throw invalidMesh("The PLY data is truncated");
      return value;
    }
    const size = SIZES[type];
    if (at + size > bytes.length) throw invalidMesh("The PLY data is truncated");
    const offset = at;
    at += size;
    switch (type) {
      case "int8":
        return view.getInt8(offset);
      case "uint8":
        return view.getUint8(offset);
      case "int16":
        return view.getInt16(offset, little);
      case "uint16":
        return view.getUint16(offset, little);
      case "int32":
        return view.getInt32(offset, little);
      case "uint32":
        return view.getUint32(offset, little);
      case "float32":
        return view.getFloat32(offset, little);
      case "float64":
        return view.getFloat64(offset, little);
    }
  };
  const colour = (type: PlyType, value: number) =>
    type.startsWith("float")
      ? Math.round(Math.min(1, Math.max(0, value)) * 255)
      : type === "uint8"
        ? value
        : Math.round(Math.min(255, Math.max(0, value)));

  for (const element of header.elements) {
    for (let item = 0; item < element.count; item++) {
      for (const [index, property] of element.properties.entries()) {
        if (property.count) {
          const length = scalar(property.count);
          if (!Number.isInteger(length) || length < 0) throw invalidMesh("Invalid PLY list");
          const list: number[] = [];
          for (let i = 0; i < length; i++) list.push(scalar(property.type));
          if (element === face && index === corners) {
            if (length < 3) throw invalidMesh("A PLY face has fewer than three vertices");
            if (list.some((v) => !Number.isInteger(v) || v < 0)) {
              throw invalidMesh("Invalid PLY face");
            }
            fan(faces, list);
          }
          continue;
        }
        const value = scalar(property.type);
        if (element !== vertex) continue;
        const axis = axes.indexOf(index);
        if (axis >= 0) positions[item * 3 + axis] = value;
        const channel = channels.indexOf(index);
        if (colors && channel >= 0) colors[item * 3 + channel] = colour(property.type, value);
      }
    }
  }
  const end = values ? values.end() : at;
  return {
    mesh: finish(positions, faces.done(), values ? "ascii" : "binary", colors),
    header,
    end,
  };
}

/** The numbers of an ASCII PLY's data, one after another, and where the last one ended. */
function asciiValues(bytes: Uint8Array, start: number) {
  const text = latin1(bytes.subarray(start));
  const pattern = /\S+/g;
  let last = 0;
  return {
    next(): number | undefined {
      const match = pattern.exec(text);
      if (!match) return undefined;
      const value = Number(match[0]);
      if (Number.isNaN(value)) throw invalidMesh("Invalid PLY number");
      last = match.index + match[0].length;
      return value;
    },
    /** The end of the line holding the last number read. */
    end(): number {
      const newline = text.indexOf("\n", last);
      return start + (newline < 0 ? text.length : newline + 1);
    },
  };
}

// --- OBJ -----------------------------------------------------------------------------------------

/** OBJ statements kept by de-identification: geometry only. */
export const OBJ_KEPT = new Set(["v", "vn", "vt", "vp", "f", "l", "p", "s"]);

/** An OBJ file's statements: keyword and the rest, comments and line continuations resolved. */
export function objStatements(bytes: Uint8Array): { keyword: string; rest: string }[] {
  const statements: { keyword: string; rest: string }[] = [];
  let pending = "";
  for (const raw of latin1(bytes).split(/\r\n|\r|\n/)) {
    let line = pending + raw;
    pending = "";
    if (line.endsWith("\\")) {
      pending = `${line.slice(0, -1)} `;
      continue;
    }
    const hash = line.indexOf("#");
    const comment = hash >= 0;
    if (comment) line = line.slice(0, hash);
    const trimmed = line.trim();
    if (trimmed === "") {
      if (comment) statements.push({ keyword: "#", rest: "" });
      continue;
    }
    const space = trimmed.search(/\s/);
    statements.push(
      space < 0
        ? { keyword: trimmed, rest: "" }
        : {
            keyword: trimmed.slice(0, space),
            rest: trimmed
              .slice(space + 1)
              .trim()
              .replace(/\s+/g, " "),
          },
    );
    if (comment) statements.push({ keyword: "#", rest: "" });
  }
  if (pending) statements.push({ keyword: "\\", rest: "" });
  return statements;
}

export function readObj(bytes: Uint8Array): { mesh: Mesh } {
  const positions = new Floats();
  const rgb: number[] = [];
  let coloured = true;
  const faces = new Indices();
  let vertices = 0;
  for (const { keyword, rest } of objStatements(bytes)) {
    if (keyword === "v") {
      const values = rest.split(/\s+/).map(Number);
      if (values.length < 3 || values.some(Number.isNaN)) throw invalidMesh("Invalid OBJ vertex");
      positions.push(values[0] as number);
      positions.push(values[1] as number);
      positions.push(values[2] as number);
      vertices++;
      if (values.length === 6) {
        for (const value of values.slice(3)) {
          rgb.push(Math.round(Math.min(1, Math.max(0, value)) * 255));
        }
      } else coloured = false;
    } else if (keyword === "f") {
      const corners = rest.split(/\s+/).map((corner) => {
        const index = Number(corner.split("/", 1)[0]);
        if (!Number.isInteger(index) || index === 0) throw invalidMesh("Invalid OBJ face");
        // Negative indices count back from the last vertex so far.
        return index > 0 ? index - 1 : vertices + index;
      });
      if (corners.length < 3 || corners.some((index) => index < 0 || index >= vertices)) {
        throw invalidMesh("Invalid OBJ face");
      }
      fan(faces, corners);
    }
  }
  const colors = coloured && rgb.length > 0 ? Uint8Array.from(rgb) : undefined;
  return { mesh: finish(positions.done(), faces.done(), "ascii", colors) };
}
