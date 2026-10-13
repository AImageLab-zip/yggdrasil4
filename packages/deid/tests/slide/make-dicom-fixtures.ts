/**
 * Makes `dicom/`, the synthetic DICOM whole-slide image of the tests and the slide E2E (WP-88):
 * the tissue of `slide.svs` as a VL Whole Slide Microscopy series (Modality SM) of five instances.
 *
 * - `level-0.dcm`: 1024 × 768, JPEG Baseline tiles of 256 (`slide.svs`'s level 0 tiles, its shared
 *   tables spliced in), TILED_FULL, a Basic Offset Table;
 * - `level-1.dcm`: 512 × 384, lossless JPEG 2000 tiles of 256 (YBR_RCT), TILED_SPARSE (each frame's
 *   position given, the frames in another order than the tiles'), no offset table;
 * - `level-2.dcm`: 256 × 192, one native RGB frame of 256 × 256 (the edge padded);
 * - `label.dcm` and `overview.dcm`: Image Type LABEL and OVERVIEW, which ingest leaves out.
 *
 * Identifying text is planted in the names, IDs, dates, institution, label text, barcode and the
 * container's identifier. Nothing is downloaded: the JPEG tiles are those of the committed
 * `slide.svs`, and the JPEG 2000 tiles lossless codestreams ImageMagick (OpenJPEG) writes, which
 * the same version writes alike on every run (the files are committed).
 *
 *   node packages/deid/tests/slide/make-dicom-fixtures.ts
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDicom, type Element } from "./build-dicom.ts";
import { H, halve, tissue, W } from "./tissue.ts";

const here = new URL(".", import.meta.url);
const svs = new Uint8Array(readFileSync(new URL("slide.svs", here)));

/** `slide.svs`'s tiled levels as whole JPEG streams (a classic little-endian TIFF). */
function svsLevels(): {
  width: number;
  height: number;
  photometric: number;
  tiles: Uint8Array[];
}[] {
  const dv = new DataView(svs.buffer, svs.byteOffset, svs.byteLength);
  const levels = [];
  for (let ifd = dv.getUint32(4, true); ifd !== 0; ) {
    const count = dv.getUint16(ifd, true);
    const fields = new Map<number, number[]>();
    const places = new Map<number, [number, number]>();
    for (let i = 0; i < count; i++) {
      const e = ifd + 2 + i * 12;
      const tag = dv.getUint16(e, true);
      const type = dv.getUint16(e + 2, true);
      const n = dv.getUint32(e + 4, true);
      const unit = type === 3 ? 2 : type === 4 ? 4 : 1;
      const at = n * unit <= 4 ? e + 8 : dv.getUint32(e + 8, true);
      places.set(tag, [at, n * unit]);
      fields.set(
        tag,
        Array.from({ length: Math.min(n, 4096) }, (_, k) =>
          unit === 2
            ? dv.getUint16(at + 2 * k, true)
            : unit === 4
              ? dv.getUint32(at + 4 * k, true)
              : (svs[at + k] ?? 0),
        ),
      );
    }
    ifd = dv.getUint32(ifd + 2 + count * 12, true);
    const offsets = fields.get(324);
    const counts = fields.get(325);
    const [tablesAt, tablesLength] = places.get(347) ?? [0, 0];
    if (!offsets || !counts || tablesLength === 0) continue;
    const tables = svs.subarray(tablesAt, tablesAt + tablesLength - 2);
    const tiles = offsets.map((at, i) => {
      const tile = svs.subarray(at + 2, at + (counts[i] ?? 0));
      const out = new Uint8Array(tables.length + tile.length);
      out.set(tables);
      out.set(tile, tables.length);
      return out;
    });
    const width = fields.get(256)?.[0] ?? 0;
    const height = fields.get(257)?.[0] ?? 0;
    levels.push({ width, height, photometric: fields.get(262)?.[0] ?? 2, tiles });
  }
  return levels;
}

const STUDY = "2.25.92648157331961472094553722094137290713";
const SERIES = "2.25.183207593621716154330221958744219130771";
const uid = (n: number) => `2.25.4517390245561820934411370${n}`;

/** What every instance holds: the patient, study, series and slide, with planted identifiers. */
function common(n: number, imageType: string): Element[] {
  return [
    [0x00080008, "CS", imageType],
    [0x00080016, "UI", "1.2.840.10008.5.1.4.1.1.77.1.6"],
    [0x00080018, "UI", uid(n)],
    [0x00080020, "DA", "20261012"],
    [0x00080023, "DA", "20261012"],
    [0x00080030, "TM", "091402"],
    [0x00080050, "SH", "ACC-Rossi-42"],
    [0x00080060, "CS", "SM"],
    [0x00080070, "LO", "Ygg Test Scanner"],
    [0x00080080, "LO", "Ospedale Rossi"],
    [0x00080090, "PN", "Bianchi^Anna"],
    [0x00100010, "PN", "Rossi^Mario"],
    [0x00100020, "LO", "PATH-77"],
    [0x00100030, "DA", "19560101"],
    [0x0020000d, "UI", STUDY],
    [0x0020000e, "UI", SERIES],
    [0x00200013, "IS", [n]],
    [0x00400512, "LO", "barcode 1956-Rossi"],
    [
      0x00480105,
      "SQ",
      [
        [
          [0x00480106, "SH", "1"],
          [0x00480112, "DS", [20]],
        ],
      ],
    ],
    [0x00480302, "UL", [1]],
    [0x00480303, "UL", [1]],
  ];
}

function image(
  width: number,
  height: number,
  tile: number,
  frames: number,
  photometric: string,
  mm: number,
): Element[] {
  return [
    [0x00280002, "US", [3]],
    [0x00280004, "CS", photometric],
    [0x00280006, "US", [0]],
    [0x00280008, "IS", [frames]],
    [0x00280010, "US", [tile]],
    [0x00280011, "US", [tile]],
    [0x00280100, "US", [8]],
    [0x00280101, "US", [8]],
    [0x00280102, "US", [7]],
    [0x00280103, "US", [0]],
    [0x00480001, "FL", [width * mm]],
    [0x00480002, "FL", [height * mm]],
    [0x00480006, "UL", [width]],
    [0x00480007, "UL", [height]],
    [0x52009229, "SQ", [[[0x00289110, "SQ", [[[0x00280030, "DS", [mm, mm]]]]]]]],
  ];
}

const sorted = (elements: Element[]) => [...elements].sort((a, b) => a[0] - b[0]);
const JPEG = "1.2.840.10008.1.2.4.50";
const NATIVE = "1.2.840.10008.1.2.1";

const [svs0] = svsLevels();
if (!svs0) throw new Error("slide.svs has no tiled levels");

/** The 256 × 256 tiles of an RGB level (edges padded white), each a lossless J2K codestream. */
function j2kTiles(pixels: Uint8Array, width: number, height: number): Uint8Array[] {
  const dir = mkdtempSync(join(tmpdir(), "ygg-j2k-"));
  const tiles: Uint8Array[] = [];
  try {
    for (let row = 0; row < Math.ceil(height / 256); row++) {
      for (let column = 0; column < Math.ceil(width / 256); column++) {
        const tile = new Uint8Array(256 * 256 * 3).fill(255);
        for (let y = 0; y < 256 && row * 256 + y < height; y++) {
          const from = ((row * 256 + y) * width + column * 256) * 3;
          const count = Math.min(256, width - column * 256) * 3;
          tile.set(pixels.subarray(from, from + count), y * 256 * 3);
        }
        const raw = join(dir, "tile.rgb");
        writeFileSync(raw, tile);
        tiles.push(
          new Uint8Array(
            execFileSync("magick", [
              "-size",
              "256x256",
              "-depth",
              "8",
              `rgb:${raw}`,
              "-quality",
              "100",
              "j2k:-",
            ]),
          ),
        );
      }
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
  return tiles;
}
const level1 = halve(tissue(), W, H);
const svs1 = { width: W / 2, height: H / 2, tiles: j2kTiles(level1, W / 2, H / 2) };
const ycc = (photometric: number) => (photometric === 6 ? "YBR_FULL_422" : "RGB");

const files: Record<string, Uint8Array> = {};
files["level-0.dcm"] = buildDicom({
  transferSyntax: JPEG,
  encapsulated: true,
  elements: sorted([
    ...common(1, "DERIVED\\PRIMARY\\VOLUME\\NONE"),
    ...image(W, H, 256, svs0.tiles.length, ycc(svs0.photometric), 0.0005),
    [0x00209311, "CS", "TILED_FULL"],
  ]),
  frames: svs0.tiles,
});

// Level 1, sparse: the frames from the last tile to the first, each with its position.
const columns1 = Math.ceil(svs1.width / 256);
const order = svs1.tiles.map((_, i) => i).reverse();
files["level-1.dcm"] = buildDicom({
  transferSyntax: "1.2.840.10008.1.2.4.90",
  encapsulated: true,
  table: "none",
  elements: sorted([
    ...common(2, "DERIVED\\PRIMARY\\VOLUME\\RESAMPLED"),
    ...image(svs1.width, svs1.height, 256, order.length, "YBR_RCT", 0.001),
    [0x00209311, "CS", "TILED_SPARSE"],
    [
      0x52009230,
      "SQ",
      order.map((tile) => [
        [
          0x0048021a,
          "SQ",
          [
            [
              [0x0040072a, "DS", [(tile % columns1) * 0.256]],
              [0x0040073a, "DS", [Math.floor(tile / columns1) * 0.256]],
              [0x0040074a, "DS", [0]],
              [0x0048021e, "SL", [(tile % columns1) * 256 + 1]],
              [0x0048021f, "SL", [Math.floor(tile / columns1) * 256 + 1]],
            ],
          ],
        ],
      ]),
    ],
  ]),
  frames: order.map((tile) => svs1.tiles[tile] as Uint8Array),
});

// Level 2: native RGB, one frame of 256 × 256 with the 256 × 192 level in its top rows.
const level2 = halve(level1, W / 2, H / 2);
const frame2 = new Uint8Array(256 * 256 * 3);
frame2.set(level2);
files["level-2.dcm"] = buildDicom({
  transferSyntax: NATIVE,
  elements: sorted([
    ...common(3, "DERIVED\\PRIMARY\\VOLUME\\RESAMPLED"),
    ...image(W / 4, H / 4, 256, 1, "RGB", 0.002),
    [0x00209311, "CS", "TILED_FULL"],
  ]),
  frames: [frame2],
});

/** A picture of the glass slide, one native frame, its text planted in the pixels too. */
function picture(n: number, kind: string, width: number, height: number): Uint8Array {
  const pixels = new Uint8Array(width * height * 3).fill(210);
  pixels.set(new TextEncoder().encode("Rossi Mario 1956"), 300);
  return buildDicom({
    transferSyntax: NATIVE,
    elements: sorted([
      ...common(n, `ORIGINAL\\PRIMARY\\${kind}\\NONE`),
      ...image(width, height, Math.max(width, height), 1, "RGB", 0.02).filter(
        ([tag]) => tag !== 0x00280010 && tag !== 0x00280011,
      ),
      [0x00280010, "US", [height]],
      [0x00280011, "US", [width]],
      [0x22000002, "UT", "Rossi Mario 1956"],
      [0x22000005, "LO", "barcode 12345"],
    ]),
    frames: [pixels],
  });
}
files["label.dcm"] = picture(4, "LABEL", 120, 60);
files["overview.dcm"] = picture(5, "OVERVIEW", 160, 60);

mkdirSync(new URL("dicom/", here), { recursive: true });
for (const [name, bytes] of Object.entries(files)) {
  writeFileSync(new URL(`dicom/${name}`, here), bytes);
}
console.log(
  Object.entries(files)
    .map(([name, bytes]) => `${name} ${bytes.length}`)
    .join("\n"),
);
