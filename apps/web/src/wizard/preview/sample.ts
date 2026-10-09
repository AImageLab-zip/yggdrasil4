/**
 * Sample images for the wizard's workspace preview (spec §11, WP-73), generated in the page: a
 * synthetic head as a NIfTI-1 volume per MR-like sequence, and a synthetic skin photo as a PNG.
 * No project data is read; nothing here comes from a patient. The bytes stay in memory, as the
 * viewers expect of every plaintext (never a Blob or an object URL).
 */
import type { ViewerData } from "@yggdrasil/plugin-api";
import type { AssetMeta } from "@yggdrasil/specs";

const VOLUME_PLUGIN = "ygg.volume@1";
const IMAGE_PLUGIN = "ygg.image2d@1";

type Tissue = "fat" | "bone" | "brain" | "csf" | "lesion" | "rim";

/** Signal of each tissue (0–1) by contrast, roughly as these sequences show them. */
const CONTRASTS = {
  t1: { fat: 0.95, bone: 0.05, brain: 0.6, csf: 0.15, lesion: 0.35, rim: 0.4 },
  t1c: { fat: 0.95, bone: 0.05, brain: 0.6, csf: 0.15, lesion: 0.35, rim: 1 },
  t2: { fat: 0.7, bone: 0.05, brain: 0.45, csf: 1, lesion: 0.85, rim: 0.75 },
  flair: { fat: 0.6, bone: 0.05, brain: 0.5, csf: 0.08, lesion: 1, rim: 0.9 },
} as const satisfies Record<string, Record<Tissue, number>>;
type Contrast = keyof typeof CONTRASTS;
const CONTRAST_ORDER: readonly Contrast[] = ["t1", "t2", "flair", "t1c"];

/** The contrast a sequence shows: its ID or name ("T1c", "t1-ce" …), else one in turn. */
export function contrastOf(sequence: { id: string; name?: string } | undefined, at = 0): Contrast {
  for (const text of [sequence?.id, sequence?.name]) {
    const key = text?.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (key === "t1" || key === "t2" || key === "flair") return key;
    if (key === "t1c" || key === "t1ce" || key === "t1gd" || key === "t1post") return "t1c";
  }
  return CONTRAST_ORDER[at % CONTRAST_ORDER.length] ?? "t1";
}

function tissueAt(x: number, y: number, z: number): Tissue | null {
  const r = Math.hypot(x / 0.9, y, z / 1.1);
  if (r > 1) return null;
  if (r > 0.92) return "fat";
  if (r > 0.84) return "bone";
  if (Math.hypot(x / 0.12, (y + 0.05) / 0.3, z / 0.45) < 1) return "csf";
  const lesion = Math.hypot(x - 0.38, y + 0.25, z - 0.1);
  if (lesion < 0.14) return "lesion";
  if (lesion < 0.2) return "rim";
  return "brain";
}

/** Voxels of the sample volume: 48 × 48 × 32, 4 mm each. */
export const SAMPLE_VOLUME = { nx: 48, ny: 48, nz: 32, spacing: 4 } as const;

/** A synthetic head in `contrast` as NIfTI-1 (int16, a scanner sform centred on the origin). */
export function sampleVolume(contrast: Contrast): Uint8Array<ArrayBuffer> {
  const { nx, ny, nz, spacing } = SAMPLE_VOLUME;
  const offset = 352;
  const out = new Uint8Array(offset + nx * ny * nz * 2);
  const view = new DataView(out.buffer);
  view.setInt32(0, 348, true);
  for (const [i, v] of [3, nx, ny, nz, 1, 1, 1, 1].entries()) view.setInt16(40 + 2 * i, v, true);
  view.setInt16(70, 4, true); // DT_SIGNED_SHORT
  view.setInt16(72, 16, true);
  for (const [i, v] of [1, spacing, spacing, spacing, 1, 1, 1, 1].entries()) {
    view.setFloat32(76 + 4 * i, v, true);
  }
  view.setFloat32(108, offset, true);
  view.setFloat32(112, 1, true);
  out[123] = 2; // NIFTI_UNITS_MM
  view.setInt16(254, 1, true); // sform_code: scanner
  const sizes = [nx, ny, nz];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) view.setFloat32(280 + 16 * r + 4 * c, r === c ? spacing : 0, true);
    view.setFloat32(280 + 16 * r + 12, (-((sizes[r] ?? 1) - 1) * spacing) / 2, true);
  }
  out.set(new TextEncoder().encode("n+1\0"), 344);
  const signal = CONTRASTS[contrast];
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        // RAS voxels: i towards the left of the screen's patient, j anterior, k superior.
        const tissue = tissueAt(
          (i - (nx - 1) / 2) / (nx / 2),
          -(j - (ny - 1) / 2) / (ny / 2),
          (k - (nz - 1) / 2) / (nz / 2),
        );
        const value = tissue === null ? 0 : Math.round(1000 * signal[tissue]);
        view.setInt16(offset + 2 * (i + nx * (j + ny * k)), value, true);
      }
    }
  }
  return out;
}

// --- PNG ---------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typed = concat([new TextEncoder().encode(type), data]);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typed, 4);
  view.setUint32(8 + data.length, crc32(typed));
  return out;
}

/** A zlib stream of stored (uncompressed) deflate blocks: valid, and needs no compressor. */
function zlibStored(data: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  const count = Math.max(1, Math.ceil(data.length / 65535));
  for (let n = 0; n < count; n++) {
    const part = data.subarray(n * 65535, (n + 1) * 65535);
    const head = new Uint8Array(5);
    head[0] = n === count - 1 ? 1 : 0; // BFINAL on the last block; BTYPE 00, stored
    new DataView(head.buffer).setUint16(1, part.length, true);
    new DataView(head.buffer).setUint16(3, ~part.length & 0xffff, true);
    blocks.push(head, part);
  }
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, ((b << 16) | a) >>> 0);
  blocks.push(adler);
  return concat(blocks);
}

/** The sample photo's size. */
export const SAMPLE_PHOTO = { width: 192, height: 144 } as const;

/** A synthetic skin photo with a pigmented lesion, as an 8-bit RGB PNG without metadata. */
export function samplePhoto(): Uint8Array<ArrayBuffer> {
  const { width, height } = SAMPLE_PHOTO;
  const raw = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 3)] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const dx = (x - width * 0.52) / (width * 0.16);
      const dy = (y - height * 0.48) / (height * 0.2);
      const edge = 1 + 0.15 * Math.sin(5 * Math.atan2(dy, dx));
      const lesion = Math.hypot(dx, dy) < edge;
      const shade = ((x * 7 + y * 13) % 9) - 4;
      const rgb = lesion ? [92 + shade, 58 + shade, 44 + shade] : [224 + shade, 182 + shade, 160];
      raw.set(rgb, y * (1 + width * 3) + 1 + x * 3);
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, deflate, adaptive filtering, no interlace
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlibStored(raw)),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

// --- Series ------------------------------------------------------------------------------------

/** A sample series for an entry: its viewer data, and the sequence it stands for. */
export interface SampleSeries {
  readonly id: string;
  /** The entry's sequence it stands for, when the entry has sequences. */
  readonly sequence?: string;
  readonly data: ViewerData;
}

const ids = new Map<string, string>();
/** A stable UUID per sample, for the `ygg:` loader's image IDs. */
function sampleId(key: string): string {
  let id = ids.get(key);
  if (!id) {
    id = crypto.randomUUID();
    ids.set(key, id);
  }
  return id;
}

const cache = new Map<string, Uint8Array<ArrayBuffer>>();

function single(key: string, meta: AssetMeta, bytes: () => Uint8Array<ArrayBuffer>): ViewerData {
  const id = sampleId(key);
  return {
    assets: [{ id, meta }],
    read: (assetId, start, end) => {
      if (assetId !== id) return Promise.reject(new Error(`no sample asset ${assetId}`));
      let all = cache.get(key);
      if (!all) {
        all = bytes();
        cache.set(key, all);
      }
      return Promise.resolve(all.slice(start ?? 0, end ?? all.length));
    },
  };
}

/**
 * The sample series of a modality entry: one per sequence (a single one without sequences) for
 * volumes, one photo for 2D images, none for plugins the preview has no sample for.
 */
export function sampleSeries(
  plugin: string,
  sequences: readonly { id: string; name: string }[],
): SampleSeries[] {
  if (plugin === VOLUME_PLUGIN) {
    const list = sequences.length > 0 ? sequences : [undefined];
    return list.map((sequence, at) => {
      const contrast = contrastOf(sequence, at);
      return {
        id: sampleId(`series-${sequence?.id ?? ""}-${contrast}`),
        ...(sequence && { sequence: sequence.id }),
        data: single(
          `volume-${contrast}`,
          { kind: "asset", format: "nifti", mediaType: "application/x-nifti" },
          () => sampleVolume(contrast),
        ),
      };
    });
  }
  if (plugin === IMAGE_PLUGIN) {
    return [
      {
        id: sampleId("series-photo"),
        data: single(
          "photo",
          {
            kind: "asset",
            format: "png",
            mediaType: "image/png",
            image: { width: SAMPLE_PHOTO.width, height: SAMPLE_PHOTO.height },
          },
          samplePhoto,
        ),
      },
    ];
  }
  return [];
}
