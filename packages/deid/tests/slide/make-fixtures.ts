/**
 * Makes `slide.svs`, the synthetic whole-slide fixture of the de-identification tests and the
 * slide E2E (WP-88): an Aperio-style tiled TIFF of three levels (1024 × 768, 512 × 384,
 * 256 × 192; JPEG tiles of 256 pixels with shared tables, as libtiff writes them through
 * ImageMagick), a thumbnail, and label and macro pictures; identifying text planted in the
 * description, the dates, the scanner's fields and the pictures' pixels. The tissue is drawn here
 * (pink blobs on white with purple nuclei), so nothing is downloaded and every run gives the same
 * pixels (ImageMagick's JPEG encoder may differ between versions; the file is committed).
 *
 *   node packages/deid/tests/slide/make-fixtures.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildTiff, type Picture } from "./build.ts";

const W = 1024;
const H = 768;

/** Level 0's pixels: tissue blobs and nuclei on a white background, RGB. */
function tissue(): Uint8Array {
  const out = new Uint8Array(W * H * 3);
  const blobs = [
    [300, 250, 210],
    [650, 450, 260],
    [850, 200, 130],
    [200, 600, 150],
  ] as const;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 246;
      let g = 244;
      let b = 247;
      for (const [cx, cy, radius] of blobs) {
        const d = Math.hypot(x - cx, y - cy) / radius;
        if (d < 1) {
          const ripple = 0.5 + 0.5 * Math.sin(x / 23 + y / 31);
          r = 232 - 20 * ripple;
          g = 160 - 40 * ripple;
          b = 190 - 20 * ripple;
          // Nuclei: small purple dots on a lattice.
          if (
            (x % 40) ** 2 + (y % 40) ** 2 < 49 ||
            ((x + 20) % 40) ** 2 + ((y + 20) % 40) ** 2 < 36
          ) {
            r = 92;
            g = 54;
            b = 140;
          }
        }
      }
      // A ruler line along the top, every 256 pixels a tick, to tell tiles apart.
      if (y < 6 && x % 256 < 128) [r, g, b] = [40, 40, 40];
      const at = (y * W + x) * 3;
      out[at] = r;
      out[at + 1] = g;
      out[at + 2] = b;
    }
  }
  return out;
}

function halve(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const w = width / 2;
  const h = height / 2;
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        const p = (yy: number, xx: number) => pixels[(yy * width + xx) * 3 + c] ?? 0;
        out[(y * w + x) * 3 + c] = Math.round(
          (p(2 * y, 2 * x) + p(2 * y, 2 * x + 1) + p(2 * y + 1, 2 * x) + p(2 * y + 1, 2 * x + 1)) /
            4,
        );
      }
    }
  }
  return out;
}

const dir = mkdtempSync(join(tmpdir(), "ygg-slide-"));

/** A level as libtiff writes it through ImageMagick: JPEG tiles of 256 with shared tables. */
function tiledLevel(pixels: Uint8Array, width: number, height: number) {
  const raw = join(dir, "level.rgb");
  const tif = join(dir, "level.tif");
  writeFileSync(raw, pixels);
  execFileSync("magick", [
    "-size",
    `${width}x${height}`,
    "-depth",
    "8",
    `rgb:${raw}`,
    "-define",
    "tiff:tile-geometry=256x256",
    "-compress",
    "jpeg",
    "-quality",
    "70",
    "-strip",
    tif,
  ]);
  const bytes = new Uint8Array(readFileSync(tif));
  // ImageMagick writes a classic little-endian TIFF: read its first directory's fields.
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ifd = dv.getUint32(4, true);
  const fields = new Map<number, number[]>();
  const places = new Map<number, [number, number]>();
  for (let i = 0; i < dv.getUint16(ifd, true); i++) {
    const e = ifd + 2 + i * 12;
    const [tag, type, count] = [
      dv.getUint16(e, true),
      dv.getUint16(e + 2, true),
      dv.getUint32(e + 4, true),
    ];
    const unit = type === 3 ? 2 : type === 4 ? 4 : 1;
    const at = count * unit <= 4 ? e + 8 : dv.getUint32(e + 8, true);
    places.set(tag, [at, count * unit]);
    fields.set(
      tag,
      Array.from({ length: count }, (_, k) =>
        unit === 2
          ? dv.getUint16(at + 2 * k, true)
          : unit === 4
            ? dv.getUint32(at + 4 * k, true)
            : (bytes[at + k] ?? 0),
      ),
    );
  }
  const offsets = fields.get(324) ?? [];
  const counts = fields.get(325) ?? [];
  const [tablesAt, tablesLength] = places.get(347) ?? [0, 0];
  return {
    data: offsets.map((at, i) => bytes.slice(at, at + (counts[i] ?? 0))),
    jpegTables: bytes.slice(tablesAt, tablesAt + tablesLength),
    photometric: fields.get(262)?.[0] ?? 2,
  };
}

/** A whole JPEG of `pixels`. */
function jpeg(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const raw = join(dir, "picture.rgb");
  writeFileSync(raw, pixels);
  return new Uint8Array(
    execFileSync("magick", [
      "-size",
      `${width}x${height}`,
      "-depth",
      "8",
      `rgb:${raw}`,
      "-quality",
      "80",
      "-strip",
      "jpg:-",
    ]),
  );
}

/** Uncompressed RGB of one colour with `text` written into its bytes (a planted leak). */
function planted(width: number, height: number, text: string): Uint8Array {
  const out = new Uint8Array(width * height * 3).fill(200);
  out.set(new TextEncoder().encode(text), 64);
  return out;
}

const level0 = tissue();
const level1 = halve(level0, W, H);
const level2 = halve(level1, W / 2, H / 2);
const thumbnail = halve(level2, W / 4, H / 4);

const description =
  "Aperio Image Library v12.0.15\r\n1024x768 [0,0 1024x768] (256x256) JPEG/RGB Q=70" +
  "|AppMag = 20|StripeWidth = 1000|ScanScope ID = SS-RossiLab|Filename = Rossi_Mario_2026-0042" +
  "|Date = 10/12/26|Time = 09:14:02|User = dr.bianchi|MPP = 0.5|Left = 25.5|Top = 23.4";

const levels: Picture[] = [];
for (const [index, [pixels, width, height]] of (
  [
    [level0, W, H],
    [level1, W / 2, H / 2],
    [level2, W / 4, H / 4],
  ] as const
).entries()) {
  const { data, jpegTables, photometric } = tiledLevel(pixels, width, height);
  levels.push({
    width,
    height,
    tile: [256, 256],
    data,
    jpegTables,
    compression: 7,
    photometric,
    description: index === 0 ? description : `Aperio Image Library v12.0.15\r\n${width}x${height}`,
    ...(index === 0 && {
      fields: [
        { tag: 305, type: 2, value: "ScanScope Console Ospedale" },
        { tag: 306, type: 2, value: "2026:10:12 09:14:02" },
        { tag: 315, type: 2, value: "Dr Bianchi" },
        {
          tag: 700,
          type: 7,
          value: new TextEncoder().encode("<x:xmpmeta>Ospedale Rossi</x:xmpmeta>"),
        },
      ],
    }),
  });
}

const svs = buildTiff([
  levels[0] as Picture,
  {
    width: W / 8,
    height: H / 8,
    rowsPerStrip: H / 8,
    data: [jpeg(thumbnail, W / 8, H / 8)],
    compression: 7,
    photometric: 6,
    description: "Aperio Image Library v12.0.15\r\nthumbnail Rossi_Mario",
  },
  levels[1] as Picture,
  levels[2] as Picture,
  {
    width: 120,
    height: 80,
    rowsPerStrip: 80,
    data: [planted(120, 80, "LABEL Rossi Mario 1956-03-14")],
    compression: 1,
    photometric: 2,
    subfileType: 1,
    description: "Aperio Image Library v12.0.15\r\nlabel 120x80",
  },
  {
    width: 240,
    height: 80,
    rowsPerStrip: 80,
    data: [planted(240, 80, "MACRO Rossi Mario barcode 0042")],
    compression: 1,
    photometric: 2,
    subfileType: 9,
    description: "Aperio Image Library v12.0.15\r\nmacro 240x80",
  },
]);
writeFileSync(new URL("./slide.svs", import.meta.url), svs);
rmSync(dir, { recursive: true });
console.log(`slide.svs: ${svs.length} bytes`);
