/**
 * De-identification of surface meshes (WP-90): what a mesh file says besides its geometry goes,
 * and nothing is converted (the file stays STL, PLY or OBJ, its vertices and faces as they were).
 *
 * - STL: a binary file's 80-byte header (often the exporting program, sometimes a name) is zeroed
 *   and bytes after its triangles are dropped; an ASCII file's solid names go (`solid`, `endsolid`).
 * - PLY: `comment` and `obj_info` lines go from the header (scanner, software, dates, texture file
 *   names), and bytes after the declared elements; the data is copied unchanged.
 * - OBJ: only geometry statements stay (`v`, `vn`, `vt`, `vp`, `f`, `l`, `p`, `s`): comments,
 *   object and group names, material libraries and names, and every other statement go.
 *
 * Surface scans can show a face or other recognizable features: series get the risk flag
 * `surface`, which the uploader confirms.
 */
import type { MeshAssetStructure } from "@yggdrasil/specs";
import { ascii, concat, latin1 } from "../bytes.ts";
import type { FieldChange, FileDeidResult } from "../file.ts";
import {
  invalidMesh,
  type MeshFormat,
  meshStructure,
  OBJ_KEPT,
  objStatements,
  plyHeader,
  readMesh,
  readPly,
  readStl,
  stlLayout,
} from "./read.ts";

export interface MeshDeid extends FileDeidResult {
  /** The de-identified file's structure, for its asset metadata. */
  readonly mesh: MeshAssetStructure;
}

/** The risk flag of every mesh. */
export const MESH_RISK = "surface";

export function deidentifyMesh(bytes: Uint8Array, format: MeshFormat): MeshDeid {
  const changes: FieldChange[] = [];
  let out: Uint8Array;
  switch (format) {
    case "stl":
      out = stl(bytes, changes);
      break;
    case "ply":
      out = ply(bytes, changes);
      break;
    case "obj":
      out = obj(bytes, changes);
      break;
  }
  // Read back, so the stored file is one viewers read, with the structure they will find.
  const mesh = meshStructure(readMesh(out, format));
  return { bytes: out, changes, riskFlags: [MESH_RISK], mesh };
}

function stl(bytes: Uint8Array, changes: FieldChange[]): Uint8Array {
  const layout = stlLayout(bytes);
  const { end } = readStl(bytes);
  if (layout.kind === "binary") {
    const out = bytes.slice(0, end);
    if (out.subarray(0, 80).some((byte) => byte !== 0)) {
      out.fill(0, 0, 80);
      changes.push({ field: "header", action: "Z" });
    }
    if (end < bytes.length) changes.push({ field: "trailing data", action: "X" });
    return out;
  }
  let named = false;
  const lines = latin1(bytes)
    .split(/\r\n|\r|\n/)
    .map((line) => {
      const match = /^(\s*)(solid|endsolid)\b(.*)$/i.exec(line);
      if (!match) return line;
      if ((match[3] ?? "").trim() !== "") named = true;
      return `${match[1]}${match[2]}`;
    });
  if (named) changes.push({ field: "solid name", action: "X" });
  return text(lines.join("\n"));
}

function ply(bytes: Uint8Array, changes: FieldChange[]): Uint8Array {
  const header = plyHeader(bytes);
  const { end } = readPly(bytes);
  const kept = header.lines.filter((line) => {
    const keyword = line.trim().split(/\s+/, 1)[0] ?? "";
    if (keyword !== "comment" && keyword !== "obj_info") return true;
    if (!changes.some((change) => change.field === keyword)) {
      changes.push({ field: keyword, action: "X" });
    }
    return false;
  });
  if (end < bytes.length) changes.push({ field: "trailing data", action: "X" });
  return concat([text(`${kept.join("\n")}\n`), bytes.subarray(header.end, end)]);
}

function obj(bytes: Uint8Array, changes: FieldChange[]): Uint8Array {
  const lines: string[] = [];
  const removed = new Set<string>();
  for (const { keyword, rest } of objStatements(bytes)) {
    if (OBJ_KEPT.has(keyword)) {
      lines.push(rest ? `${keyword} ${rest}` : keyword);
      continue;
    }
    // Only the format's own keywords name a change: an unknown one could be anything.
    const field =
      keyword === "#" ? "comment" : OBJ_KEYWORDS.has(keyword) ? keyword : "other statements";
    if (!removed.has(field)) {
      removed.add(field);
      changes.push({ field, action: "X" });
    }
  }
  return text(`${lines.join("\n")}\n`);
}

/** OBJ statements other than geometry, by the format's own keywords. */
const OBJ_KEYWORDS = new Set(
  (
    "o g mtllib usemtl cstype deg bmat step curv curv2 surf parm trim hole scrv sp end con mg " +
    "bevel c_interp d_interp lod shadow_obj trace_obj ctech stech call csh maplib usemap"
  ).split(" "),
);

/** Text that stays in a de-identified file: printable ASCII and line ends only. */
function text(value: string): Uint8Array {
  if (/[^\t\n\r\x20-\x7e]/.test(value)) {
    throw invalidMesh("The mesh file holds characters other than ASCII in its geometry");
  }
  return ascii(value);
}
