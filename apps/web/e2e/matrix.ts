/**
 * The decode matrix (WP-69): synthetic, generated files for every transfer syntax and photometric
 * interpretation the viewer's DICOM loader decodes, multi-frame instances, PNG and JPEG pictures
 * of each kind the picture decoder meets, and every EXIF orientation. Each fixture knows a few of
 * its pixel values, which `decode-matrix.spec.ts` reads back from the decoded image.
 *
 * Compressed frames are written by the encoders of the codecs the DICOM image loader decodes with
 * (CharLS, OpenJPEG, OpenJPH, libjpeg-turbo, libjxl: their WASM builds, run in Node), except RLE
 * and lossless JPEG (process 14), whose encoders are written here: the loader's decoders are
 * independent implementations of them. A 12-bit JPEG Extended frame and a JPEG XL recompressed
 * JPEG, which no codec of the loader encodes, are committed codestreams (`codestreams/`, written by
 * its `generate.py` with imagecodecs). Every pixel is generated; no file holds patient data.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { crc32, deflateRawSync, deflateSync } from "node:zlib";
import { newUid, type SynthPngOptions, synthPng } from "../../../scripts/seed/synthetic.ts";

const require = createRequire(import.meta.url);

/** A committed codestream of `codestreams/` (see its `generate.py`). */
const codestream = (name: string) =>
  new Uint8Array(readFileSync(new URL(`codestreams/${name}`, import.meta.url)));

// --- Images ----------------------------------------------------------------------------------

export const WIDTH = 40;
export const HEIGHT = 30;

/** A grey fixture's value at column x, row y of frame f (16 bits). */
export const grey16 = (x: number, y: number, f = 0) => 100 + 29 * x + 97 * y + 300 * f;
/** An 8-bit grey fixture's value. */
export const grey8 = (x: number, y: number, f = 0) => (3 * x + 4 * y + 9 * f) & 0xff;
/** A signed fixture's value (12 bits stored, −1000 to about 1400). */
export const signed12 = (x: number, y: number) => -1000 + 31 * x + 41 * y;

type Rgb = readonly [number, number, number];

/** Four flat quadrants of colour fixtures: top-left, top-right, bottom-left, bottom-right. */
export const QUADRANTS: readonly Rgb[] = [
  [220, 40, 40],
  [40, 180, 60],
  [40, 80, 220],
  [230, 200, 40],
];

export const quadrantOf = (x: number, y: number) =>
  (y < HEIGHT / 2 ? 0 : 2) + (x < WIDTH / 2 ? 0 : 1);
const colourAt = (x: number, y: number): Rgb => QUADRANTS[quadrantOf(x, y)] ?? [0, 0, 0];

/** Pixels sampled on grey fixtures: the corners and an inner point. */
export const GREY_SAMPLES: readonly (readonly [number, number])[] = [
  [0, 0],
  [WIDTH - 1, 0],
  [0, HEIGHT - 1],
  [WIDTH - 1, HEIGHT - 1],
  [17, 11],
];
/** Pixels sampled on colour fixtures: each quadrant's centre. */
export const COLOUR_SAMPLES: readonly (readonly [number, number])[] = [
  [10, 7],
  [30, 7],
  [10, 22],
  [30, 22],
];

// --- Codecs ----------------------------------------------------------------------------------

interface FrameInfo {
  width: number;
  height: number;
  bitsPerSample: number;
  componentCount: number;
  isSigned?: boolean;
  isUsingColorTransform?: boolean;
}

interface Encoder {
  getDecodedBuffer(frame: FrameInfo): Uint8Array;
  encode(): void;
  getEncodedBuffer(): Uint8Array;
  delete(): void;
}

interface Codecs {
  charls: { JpegLSEncoder: new () => Encoder & { setNearLossless(near: number): void } };
  openjpeg: {
    J2KEncoder: new () => Encoder & {
      setDecompositions(n: number): void;
      setQuality(lossless: boolean, quality: number): void;
    };
  };
  openjph: {
    HTJ2KEncoder: new () => Encoder & {
      setDecompositions(n: number): void;
      setQuality(reversible: boolean, step: number): void;
      setProgressionOrder(order: number): void;
    };
  };
  jpeg: {
    JPEGEncoder: new () => Encoder & {
      setQuality(quality: number): void;
      setProgressive(progressive: boolean): void;
      setSubSampling(subsampling: number): void;
    };
  };
  jxl: {
    JpegXLEncoder: new () => Encoder & {
      setLossless(lossless: boolean): void;
      setDistance(distance: number): void;
    };
  };
}

let codecs: Promise<Codecs> | undefined;

/** The codecs' WASM builds, loaded once. */
function loadCodecs(): Promise<Codecs> {
  codecs ??= (async () => {
    type Factory = (options?: object) => Promise<unknown>;
    const load = (name: string) => require(name) as Factory | { default: Factory };
    const call = (module: Factory | { default: Factory }, options?: object) =>
      (typeof module === "function" ? module : module.default)(options);
    const jxlWasm = readFileSync(require.resolve("@cornerstonejs/codec-libjxl/encodewasm"));
    const [charls, openjpeg, openjph, jpeg, jxl] = await Promise.all([
      call(load("@cornerstonejs/codec-charls/wasmjs")),
      call(load("@cornerstonejs/codec-openjpeg/wasmjs")),
      call(load("@cornerstonejs/codec-openjph/wasmjs")),
      call(load("@cornerstonejs/codec-libjpeg-turbo-8bit/wasmjs")),
      call(load("@cornerstonejs/codec-libjxl/encodewasmjs"), { wasmBinary: jxlWasm }),
    ]);
    return { charls, openjpeg, openjph, jpeg, jxl } as Codecs;
  })();
  return codecs;
}

/** Runs an encoder over one frame's samples (native byte order, interleaved colour). */
function run<E extends Encoder>(encoder: E, frame: FrameInfo, samples: Uint8Array): Uint8Array {
  try {
    encoder.getDecodedBuffer(frame).set(samples);
    encoder.encode();
    return Uint8Array.from(encoder.getEncodedBuffer());
  } finally {
    encoder.delete();
  }
}

// --- RLE (PS3.5 Annex G) -------------------------------------------------------------------------

/** PackBits of one segment's bytes, row by row. */
function packBits(bytes: Uint8Array, rowLength: number): Uint8Array {
  const out: number[] = [];
  for (let start = 0; start < bytes.length; start += rowLength) {
    const row = bytes.subarray(start, start + rowLength);
    let i = 0;
    while (i < row.length) {
      let run = 1;
      while (i + run < row.length && run < 128 && row[i + run] === row[i]) run++;
      if (run >= 2) {
        out.push(257 - run, row[i] ?? 0);
        i += run;
        continue;
      }
      let literal = 1;
      while (
        i + literal < row.length &&
        literal < 128 &&
        !(i + literal + 1 < row.length && row[i + literal] === row[i + literal + 1])
      ) {
        literal++;
      }
      out.push(literal - 1, ...row.subarray(i, i + literal));
      i += literal;
    }
  }
  if (out.length % 2) out.push(0x80); // A no-op pads the segment to an even length.
  return Uint8Array.from(out);
}

/** An RLE frame: one segment per byte of each sample, most significant first. */
function rle(samples: Uint8Array, info: PixelInfo): Uint8Array {
  const bytes = info.bitsAllocated / 8;
  const count = WIDTH * HEIGHT;
  const segments: Uint8Array[] = [];
  for (let s = 0; s < info.samples; s++) {
    for (let b = bytes - 1; b >= 0; b--) {
      const plane = new Uint8Array(count);
      for (let p = 0; p < count; p++) plane[p] = samples[(p * info.samples + s) * bytes + b] ?? 0;
      segments.push(packBits(plane, WIDTH));
    }
  }
  const header = new Uint8Array(64);
  const view = new DataView(header.buffer);
  view.setUint32(0, segments.length, true);
  let offset = 64;
  for (const [i, segment] of segments.entries()) {
    view.setUint32(4 + 4 * i, offset, true);
    offset += segment.length;
  }
  return concat([header, ...segments]);
}

// --- Lossless JPEG (ITU T.81 process 14) --------------------------------------------------------

/**
 * A lossless JPEG of one grey component with predictor `predictor` (1–7) and no point transform.
 * One Huffman table codes the difference categories 0–16 with 5 bits each.
 */
function losslessJpeg(samples: Uint8Array, precision: number, predictor: number): Uint8Array {
  const value = (x: number, y: number) =>
    precision > 8
      ? (samples[2 * (y * WIDTH + x)] ?? 0) | ((samples[2 * (y * WIDTH + x) + 1] ?? 0) << 8)
      : (samples[y * WIDTH + x] ?? 0);
  const bits: number[] = [];
  const put = (code: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((code >> i) & 1);
  };
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const ra = x > 0 ? value(x - 1, y) : 0;
      const rb = y > 0 ? value(x, y - 1) : 0;
      const rc = x > 0 && y > 0 ? value(x - 1, y - 1) : 0;
      let px: number;
      if (x === 0 && y === 0) px = 1 << (precision - 1);
      else if (y === 0) px = ra;
      else if (x === 0) px = rb;
      else {
        px = [
          0,
          ra,
          rb,
          rc,
          ra + rb - rc,
          ra + ((rb - rc) >> 1),
          rb + ((ra - rc) >> 1),
          (ra + rb) >> 1,
        ][predictor] as number;
      }
      let diff = (value(x, y) - px) & 0xffff;
      if (diff >= 0x8000) diff -= 0x10000;
      const magnitude = Math.abs(diff);
      const category = magnitude === 0 ? 0 : Math.floor(Math.log2(magnitude)) + 1;
      put(category, 5);
      if (category > 0 && category < 16)
        put(diff > 0 ? diff : diff - 1 + (1 << category), category);
    }
  }
  while (bits.length % 8) bits.push(1);
  const entropy: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | (bits[i + b] ?? 0);
    entropy.push(byte);
    if (byte === 0xff) entropy.push(0);
  }
  const segment = (marker: number, body: readonly number[]) => [
    0xff,
    marker,
    (body.length + 2) >> 8,
    (body.length + 2) & 0xff,
    ...body,
  ];
  const counts = Array.from({ length: 16 }, (_, i) => (i === 4 ? 17 : 0));
  const symbols = Array.from({ length: 17 }, (_, i) => i);
  return Uint8Array.from([
    0xff,
    0xd8,
    ...segment(0xc3, [
      precision,
      HEIGHT >> 8,
      HEIGHT & 0xff,
      WIDTH >> 8,
      WIDTH & 0xff,
      1,
      1,
      0x11,
      0,
    ]),
    ...segment(0xc4, [0x00, ...counts, ...symbols]),
    ...segment(0xda, [1, 1, 0x00, predictor, 0, 0]),
    ...entropy,
    0xff,
    0xd9,
  ]);
}

// --- DICOM writing ---------------------------------------------------------------------------

const LONG_VRS = new Set(["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"]);

type Value = string | readonly number[] | Uint8Array;

interface Element {
  readonly tag: number;
  readonly vr: string;
  readonly value: Value;
  /** Undefined length: `value` is encapsulated items ending with the delimiter. */
  readonly undefinedLength?: boolean;
}

interface Syntax {
  readonly explicit: boolean;
  readonly little: boolean;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const ascii = (text: string) => new TextEncoder().encode(text);

function valueBytes({ vr, value }: Element, little: boolean): Uint8Array {
  if (typeof value === "string") {
    const padded = value.length % 2 === 0 ? value : value + (vr === "UI" ? "\0" : " ");
    return ascii(padded);
  }
  if (value instanceof Uint8Array) {
    if (vr !== "OW" || little) return value;
    // OW is 16-bit words: big endian swaps each.
    const swapped = new Uint8Array(value.length);
    for (let i = 0; i + 1 < value.length; i += 2) {
      swapped[i] = value[i + 1] ?? 0;
      swapped[i + 1] = value[i] ?? 0;
    }
    return swapped;
  }
  const size = vr === "UL" ? 4 : 2;
  const out = new Uint8Array(value.length * size);
  const view = new DataView(out.buffer);
  for (const [i, v] of value.entries()) {
    if (vr === "UL") view.setUint32(i * size, v, little);
    else if (vr === "SS") view.setInt16(i * size, v, little);
    else view.setUint16(i * size, v, little);
  }
  return out;
}

function encode(elements: readonly Element[], { explicit, little }: Syntax): Uint8Array {
  const sorted = [...elements].sort((a, b) => a.tag - b.tag);
  return concat(
    sorted.map((element) => {
      const value = valueBytes(element, little);
      const long = LONG_VRS.has(element.vr);
      const length = element.undefinedLength ? 0xffff_ffff : value.length;
      const head = new Uint8Array(explicit ? (long ? 12 : 8) : 8);
      const view = new DataView(head.buffer);
      view.setUint16(0, element.tag >>> 16, little);
      view.setUint16(2, element.tag & 0xffff, little);
      if (!explicit) view.setUint32(4, length, little);
      else {
        head.set(ascii(element.vr), 4);
        if (long) view.setUint32(8, length, little);
        else view.setUint16(6, length, little);
      }
      return concat([head, value]);
    }),
  );
}

/** Encapsulated pixel data: a basic offset table, then one fragment per frame. */
function encapsulate(frames: readonly Uint8Array[]): Element {
  const item = (data: Uint8Array) => {
    const padded = data.length % 2 ? concat([data, new Uint8Array(1)]) : data;
    const head = new Uint8Array(8);
    const view = new DataView(head.buffer);
    view.setUint16(0, 0xfffe, true);
    view.setUint16(2, 0xe000, true);
    view.setUint32(4, padded.length, true);
    return concat([head, padded]);
  };
  const fragments = frames.map(item);
  const table = new Uint8Array(4 * frames.length);
  let offset = 0;
  for (const [i, fragment] of fragments.entries()) {
    new DataView(table.buffer).setUint32(4 * i, offset, true);
    offset += fragment.length;
  }
  const delimiter = new Uint8Array([0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0]);
  return {
    tag: 0x7fe0_0010,
    vr: "OB",
    value: concat([item(table), ...fragments, delimiter]),
    undefinedLength: true,
  };
}

// --- Fixtures ----------------------------------------------------------------------------------

/** How a fixture's pixels are stored. */
interface PixelInfo {
  readonly samples: 1 | 3;
  readonly bitsAllocated: 8 | 16;
  readonly bitsStored: number;
  readonly signed: boolean;
  readonly photometric: string;
  /** Colour by plane (1) rather than by pixel (0). */
  readonly planar?: 0 | 1;
}

/** A pixel to check: `[column, row]` of frame `frame` and its values after decoding. */
export interface Expected {
  readonly pixel: readonly [number, number];
  readonly frame: number;
  /** One value (grey) or red, green and blue. */
  readonly values: readonly number[];
  /** The largest difference allowed (lossy encodings). */
  readonly tolerance: number;
}

export interface DicomFixture {
  /** A short key (`D01`…): the Patient ID is `SRC-<key>`, so each fixture is its own patient. */
  readonly key: string;
  /** The Series Description. */
  readonly name: string;
  readonly transferSyntax: string;
  readonly photometric: string;
  readonly frames: number;
  readonly file: Uint8Array;
  readonly expected: readonly Expected[];
  /** MONOCHROME1: the brightest stored value displays darkest. */
  readonly inverted?: boolean;
}

const IMPLICIT = "1.2.840.10008.1.2";
const EXPLICIT = "1.2.840.10008.1.2.1";
const BIG_ENDIAN = "1.2.840.10008.1.2.2";
const DEFLATED = "1.2.840.10008.1.2.1.99";
const ENCAPSULATED_UNCOMPRESSED = "1.2.840.10008.1.2.1.98";
const DEFLATED_FRAMES = "1.2.840.10008.1.2.8.1";
const RLE = "1.2.840.10008.1.2.5";
const SECONDARY_CAPTURE = "1.2.840.10008.5.1.4.1.1.7";
const MULTI_FRAME_GREY = "1.2.840.10008.5.1.4.1.1.7.3";
const IMPLEMENTATION_UID = "2.25.193318504424374216395307035117405330537";

/** One frame's samples in native little-endian order, interleaved (planar 0). */
function frameSamples(info: PixelInfo, f: number): Uint8Array {
  const count = WIDTH * HEIGHT;
  const bytes = info.bitsAllocated / 8;
  const out = new Uint8Array(count * info.samples * bytes);
  const view = new DataView(out.buffer);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const p = y * WIDTH + x;
      if (info.samples === 3) {
        out.set(colourAt(x, y), 3 * p);
        continue;
      }
      const v = info.signed ? signed12(x, y) : bytes === 2 ? grey16(x, y, f) : grey8(x, y, f);
      if (bytes === 2) view.setUint16(2 * p, v & 0xffff, true);
      else out[p] = v;
    }
  }
  return out;
}

/** RGB to YCbCr (JFIF, full range), as YBR_FULL stores it. */
function toYbr([r, g, b]: Rgb): Rgb {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return [
    clamp(0.299 * r + 0.587 * g + 0.114 * b),
    clamp(-0.168736 * r - 0.331264 * g + 0.5 * b + 128),
    clamp(0.5 * r - 0.418688 * g - 0.081312 * b + 128),
  ];
}

/** How a fixture's frames are written. */
type Encoding =
  | { readonly kind: "native"; readonly syntax: string }
  | {
      readonly kind: "encapsulated";
      readonly syntax: string;
      readonly encode: (samples: Uint8Array, info: PixelInfo) => Uint8Array;
      /** Allowed difference per value (lossy). */
      readonly tolerance?: number;
      /** The photometric interpretation the encoder's output has (YBR_RCT…). */
      readonly photometric?: string;
    };

interface Spec {
  readonly name: string;
  readonly info: PixelInfo;
  readonly encoding: Encoding;
  readonly frames?: number;
  /** Converts the interleaved RGB samples into what the photometric interpretation stores. */
  readonly store?: (samples: Uint8Array) => Uint8Array;
  readonly extra?: readonly Element[];
}

function dicomFixture(key: string, spec: Spec): DicomFixture {
  const { info, encoding } = spec;
  const frames = spec.frames ?? 1;
  const photometric =
    (encoding.kind === "encapsulated" && encoding.photometric) || info.photometric;
  const syntax = encoding.syntax;
  const datasetSyntax: Syntax = {
    explicit: syntax !== IMPLICIT,
    little: syntax !== BIG_ENDIAN,
  };
  const instanceUid = newUid();
  const sopClass = frames > 1 && info.samples === 1 ? MULTI_FRAME_GREY : SECONDARY_CAPTURE;
  const stored = Array.from({ length: frames }, (_, f) => {
    const samples = frameSamples(info, f);
    return spec.store ? spec.store(samples) : samples;
  });
  const pixelData: Element =
    encoding.kind === "native"
      ? { tag: 0x7fe0_0010, vr: info.bitsAllocated === 16 ? "OW" : "OB", value: concat(stored) }
      : encapsulate(stored.map((samples) => encoding.encode(samples, info)));
  const elements: Element[] = [
    { tag: 0x0008_0016, vr: "UI", value: sopClass },
    { tag: 0x0008_0018, vr: "UI", value: instanceUid },
    { tag: 0x0008_0060, vr: "CS", value: info.samples === 3 ? "PX" : "DX" },
    { tag: 0x0008_0064, vr: "CS", value: "SYN" },
    { tag: 0x0008_103e, vr: "LO", value: spec.name },
    { tag: 0x0010_0010, vr: "PN", value: "Doe^Jane" },
    { tag: 0x0010_0020, vr: "LO", value: `SRC-${key}` },
    { tag: 0x0020_000d, vr: "UI", value: newUid() },
    { tag: 0x0020_000e, vr: "UI", value: newUid() },
    { tag: 0x0020_0011, vr: "IS", value: "1" },
    { tag: 0x0020_0013, vr: "IS", value: "1" },
    { tag: 0x0028_0002, vr: "US", value: [info.samples] },
    { tag: 0x0028_0004, vr: "CS", value: photometric },
    ...(info.samples === 3 ? [{ tag: 0x0028_0006, vr: "US", value: [info.planar ?? 0] }] : []),
    ...(frames > 1 ? [{ tag: 0x0028_0008, vr: "IS", value: String(frames) }] : []),
    { tag: 0x0028_0010, vr: "US", value: [HEIGHT] },
    { tag: 0x0028_0011, vr: "US", value: [WIDTH] },
    { tag: 0x0028_0100, vr: "US", value: [info.bitsAllocated] },
    { tag: 0x0028_0101, vr: "US", value: [info.bitsStored] },
    { tag: 0x0028_0102, vr: "US", value: [info.bitsStored - 1] },
    { tag: 0x0028_0103, vr: "US", value: [info.signed ? 1 : 0] },
    ...(encoding.kind === "encapsulated" && encoding.tolerance
      ? [{ tag: 0x0028_2110, vr: "CS", value: "01" }]
      : []),
    ...(spec.extra ?? []),
    pixelData,
  ];
  const meta = encode(
    [
      { tag: 0x0002_0001, vr: "OB", value: new Uint8Array([0, 1]) },
      { tag: 0x0002_0002, vr: "UI", value: sopClass },
      { tag: 0x0002_0003, vr: "UI", value: instanceUid },
      { tag: 0x0002_0010, vr: "UI", value: syntax },
      { tag: 0x0002_0012, vr: "UI", value: IMPLEMENTATION_UID },
    ],
    { explicit: true, little: true },
  );
  let dataset = encode(elements, datasetSyntax);
  if (syntax === DEFLATED) dataset = deflateRawSync(dataset);
  const file = concat([
    new Uint8Array(128),
    ascii("DICM"),
    encode([{ tag: 0x0002_0000, vr: "UL", value: [meta.length] }], {
      explicit: true,
      little: true,
    }),
    meta,
    dataset,
  ]);
  const tolerance = (encoding.kind === "encapsulated" && encoding.tolerance) || 0;
  const expected: Expected[] = [];
  // Palette images display as colour: their entries are the quadrants' colours.
  const colour = info.samples === 3 || info.photometric === "PALETTE COLOR";
  for (let f = 0; f < frames; f++) {
    if (colour) {
      for (const pixel of COLOUR_SAMPLES) {
        expected.push({ pixel, frame: f, values: colourAt(...pixel), tolerance: tolerance || 2 });
      }
      continue;
    }
    for (const pixel of GREY_SAMPLES) {
      const [x, y] = pixel;
      const value = info.signed
        ? signed12(x, y)
        : info.bitsAllocated === 16
          ? grey16(x, y, f)
          : grey8(x, y, f);
      expected.push({ pixel, frame: f, values: [value], tolerance });
    }
  }
  return {
    key,
    name: spec.name,
    transferSyntax: syntax,
    photometric,
    frames,
    file,
    expected,
    inverted: info.photometric === "MONOCHROME1",
  };
}

const GREY16: PixelInfo = {
  samples: 1,
  bitsAllocated: 16,
  bitsStored: 16,
  signed: false,
  photometric: "MONOCHROME2",
};
const GREY8: PixelInfo = { ...GREY16, bitsAllocated: 8, bitsStored: 8 };
const RGB: PixelInfo = { ...GREY8, samples: 3, photometric: "RGB", planar: 0 };

/** The 16-bit samples' frame description for a codec. */
const frameOf = (info: PixelInfo, extra: Partial<FrameInfo> = {}): FrameInfo => ({
  width: WIDTH,
  height: HEIGHT,
  bitsPerSample: info.bitsAllocated === 16 ? info.bitsStored : 8,
  componentCount: info.samples,
  isSigned: info.signed,
  isUsingColorTransform: false,
  ...extra,
});

/** Interleaved RGB stored by plane. */
function byPlane(samples: Uint8Array): Uint8Array {
  const count = samples.length / 3;
  const out = new Uint8Array(samples.length);
  for (let p = 0; p < count; p++) {
    for (let c = 0; c < 3; c++) out[c * count + p] = samples[3 * p + c] ?? 0;
  }
  return out;
}

function ybrFull(samples: Uint8Array): Uint8Array {
  const out = new Uint8Array(samples.length);
  for (let p = 0; p < samples.length; p += 3) {
    out.set(toYbr([samples[p] ?? 0, samples[p + 1] ?? 0, samples[p + 2] ?? 0]), p);
  }
  return out;
}

/** YBR_FULL_422: two lumas then the pair's shared Cb and Cr, for each horizontal pair. */
function ybrFull422(samples: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let p = 0; p < samples.length / 3; p += 2) {
    const a = toYbr([samples[3 * p] ?? 0, samples[3 * p + 1] ?? 0, samples[3 * p + 2] ?? 0]);
    const b = toYbr([samples[3 * p + 3] ?? 0, samples[3 * p + 4] ?? 0, samples[3 * p + 5] ?? 0]);
    out.push(a[0], b[0], Math.round((a[1] + b[1]) / 2), Math.round((a[2] + b[2]) / 2));
  }
  return Uint8Array.from(out);
}

/** 8-bit indices into a four-entry palette of the quadrant colours (16-bit LUT entries). */
function paletteFixture(): Spec {
  const descriptor = [QUADRANTS.length, 0, 16];
  const lut = (c: number) => {
    const out = new Uint8Array(QUADRANTS.length * 2);
    for (const [i, colour] of QUADRANTS.entries()) {
      new DataView(out.buffer).setUint16(2 * i, (colour[c] ?? 0) * 257, true);
    }
    return out;
  };
  return {
    name: "PALETTE COLOR",
    info: { ...GREY8, photometric: "PALETTE COLOR" },
    encoding: { kind: "native", syntax: EXPLICIT },
    store: () => {
      const out = new Uint8Array(WIDTH * HEIGHT);
      for (let y = 0; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) out[y * WIDTH + x] = quadrantOf(x, y);
      }
      return out;
    },
    extra: [
      { tag: 0x0028_1101, vr: "US", value: descriptor },
      { tag: 0x0028_1102, vr: "US", value: descriptor },
      { tag: 0x0028_1103, vr: "US", value: descriptor },
      { tag: 0x0028_1201, vr: "OW", value: lut(0) },
      { tag: 0x0028_1202, vr: "OW", value: lut(1) },
      { tag: 0x0028_1203, vr: "OW", value: lut(2) },
    ],
  };
}

/** Every DICOM fixture of the matrix, each its own patient (`SRC-D01`…). */
export async function dicomMatrix(): Promise<DicomFixture[]> {
  const { charls, openjpeg, openjph, jpeg, jxl } = await loadCodecs();
  const jpegLs =
    (near = 0) =>
    (samples: Uint8Array, info: PixelInfo) => {
      const encoder = new charls.JpegLSEncoder();
      if (near) encoder.setNearLossless(near);
      return run(encoder, frameOf(info), samples);
    };
  const j2k =
    (lossless: boolean, colourTransform = false) =>
    (samples: Uint8Array, info: PixelInfo) => {
      const encoder = new openjpeg.J2KEncoder();
      encoder.setDecompositions(2);
      if (!lossless) encoder.setQuality(false, 0.002);
      return run(
        encoder,
        frameOf(info, { isUsingColorTransform: colourTransform }),
        info.bitsAllocated === 16 ? samples : samples,
      );
    };
  const htj2k = (reversible: boolean, order?: number) => (samples: Uint8Array, info: PixelInfo) => {
    const encoder = new openjph.HTJ2KEncoder();
    encoder.setDecompositions(2);
    if (!reversible) encoder.setQuality(false, 0.001);
    if (order !== undefined) encoder.setProgressionOrder(order);
    return run(encoder, frameOf(info), samples);
  };
  const baseline =
    ({ sof1 = false } = {}) =>
    (samples: Uint8Array, info: PixelInfo) => {
      const encoder = new jpeg.JPEGEncoder();
      encoder.setQuality(95);
      const out = run(encoder, frameOf(info), samples);
      // Process 2 (extended, Huffman): SOF1 instead of SOF0, the same 8-bit stream otherwise.
      if (sof1) {
        for (let i = 2; i + 1 < out.length; i++) {
          if (out[i] === 0xff && out[i + 1] === 0xc0) {
            out[i + 1] = 0xc1;
            break;
          }
        }
      }
      return out;
    };
  const jpegXl = (lossless: boolean) => (samples: Uint8Array, info: PixelInfo) => {
    const encoder = new jxl.JpegXLEncoder();
    encoder.setLossless(lossless);
    if (!lossless) encoder.setDistance(1);
    return run(encoder, frameOf(info), samples);
  };
  const deflateFrame = (samples: Uint8Array) => deflateRawSync(samples);

  const specs: Spec[] = [
    { name: "IMPLICIT LE", info: GREY16, encoding: { kind: "native", syntax: IMPLICIT } },
    { name: "EXPLICIT LE", info: GREY16, encoding: { kind: "native", syntax: EXPLICIT } },
    { name: "EXPLICIT BE", info: GREY16, encoding: { kind: "native", syntax: BIG_ENDIAN } },
    { name: "DEFLATED", info: GREY16, encoding: { kind: "native", syntax: DEFLATED } },
    {
      name: "ENCAPSULATED UNCOMPRESSED",
      info: GREY16,
      encoding: { kind: "encapsulated", syntax: ENCAPSULATED_UNCOMPRESSED, encode: (s) => s },
    },
    {
      name: "DEFLATED FRAMES",
      info: GREY16,
      encoding: { kind: "encapsulated", syntax: DEFLATED_FRAMES, encode: deflateFrame },
    },
    { name: "RLE", info: GREY16, encoding: { kind: "encapsulated", syntax: RLE, encode: rle } },
    {
      name: "JPEG LOSSLESS SV1",
      info: GREY16,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.70",
        encode: (s) => losslessJpeg(s, 16, 1),
      },
    },
    {
      name: "JPEG LOSSLESS P7",
      info: GREY16,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.57",
        encode: (s) => losslessJpeg(s, 16, 7),
      },
    },
    {
      name: "JPEG-LS LOSSLESS",
      info: GREY16,
      encoding: { kind: "encapsulated", syntax: "1.2.840.10008.1.2.4.80", encode: jpegLs() },
    },
    {
      name: "JPEG-LS NEAR",
      info: GREY16,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.81",
        encode: jpegLs(2),
        tolerance: 2,
      },
    },
    {
      name: "JPEG 2000 LOSSLESS",
      info: GREY16,
      encoding: { kind: "encapsulated", syntax: "1.2.840.10008.1.2.4.90", encode: j2k(true) },
    },
    {
      name: "JPEG 2000",
      info: GREY16,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.91",
        encode: j2k(false),
        tolerance: 40,
      },
    },
    {
      name: "HTJ2K LOSSLESS",
      info: GREY16,
      encoding: { kind: "encapsulated", syntax: "1.2.840.10008.1.2.4.201", encode: htj2k(true) },
    },
    {
      name: "HTJ2K RPCL",
      info: GREY16,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.202",
        encode: htj2k(true, 2),
      },
    },
    {
      name: "HTJ2K",
      info: GREY16,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.203",
        encode: htj2k(false),
        tolerance: 40,
      },
    },
    {
      name: "JPEG XL LOSSLESS",
      info: GREY16,
      encoding: { kind: "encapsulated", syntax: "1.2.840.10008.1.2.4.110", encode: jpegXl(true) },
    },
    {
      name: "JPEG XL",
      info: GREY8,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.112",
        encode: jpegXl(false),
        tolerance: 6,
      },
    },
    {
      name: "JPEG BASELINE GREY",
      info: GREY8,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.50",
        encode: baseline(),
        tolerance: 6,
      },
    },
    {
      name: "JPEG EXTENDED",
      info: GREY8,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.51",
        encode: baseline({ sof1: true }),
        tolerance: 6,
      },
    },
    { name: "GREY 8 BIT", info: GREY8, encoding: { kind: "native", syntax: EXPLICIT } },
    {
      name: "SIGNED",
      info: { ...GREY16, bitsStored: 12, signed: true },
      encoding: { kind: "native", syntax: EXPLICIT },
    },
    {
      name: "MONOCHROME1",
      info: { ...GREY16, photometric: "MONOCHROME1" },
      encoding: { kind: "native", syntax: EXPLICIT },
    },
    {
      name: "MULTI-FRAME",
      info: GREY16,
      frames: 3,
      encoding: { kind: "native", syntax: EXPLICIT },
    },
    {
      name: "MULTI-FRAME RLE",
      info: GREY16,
      frames: 3,
      encoding: { kind: "encapsulated", syntax: RLE, encode: rle },
    },
    {
      name: "MULTI-FRAME JPEG-LS",
      info: GREY16,
      frames: 3,
      encoding: { kind: "encapsulated", syntax: "1.2.840.10008.1.2.4.80", encode: jpegLs() },
    },
    { name: "RGB", info: RGB, encoding: { kind: "native", syntax: EXPLICIT } },
    {
      name: "RGB PLANAR",
      info: { ...RGB, planar: 1 },
      encoding: { kind: "native", syntax: EXPLICIT },
      store: byPlane,
    },
    {
      name: "YBR_FULL",
      info: { ...RGB, photometric: "YBR_FULL" },
      encoding: { kind: "native", syntax: EXPLICIT },
      store: ybrFull,
    },
    {
      name: "YBR_FULL_422",
      info: { ...RGB, photometric: "YBR_FULL_422" },
      encoding: { kind: "native", syntax: EXPLICIT },
      store: ybrFull422,
    },
    paletteFixture(),
    { name: "RGB RLE", info: RGB, encoding: { kind: "encapsulated", syntax: RLE, encode: rle } },
    {
      name: "RGB JPEG BASELINE",
      info: { ...RGB, photometric: "YBR_FULL_422" },
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.50",
        encode: baseline(),
        tolerance: 8,
      },
    },
    {
      name: "RGB JPEG-LS",
      info: RGB,
      encoding: { kind: "encapsulated", syntax: "1.2.840.10008.1.2.4.80", encode: jpegLs() },
    },
    {
      name: "YBR_RCT JPEG 2000",
      info: RGB,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.90",
        encode: j2k(true, true),
        photometric: "YBR_RCT",
      },
    },
    {
      name: "RGB HTJ2K",
      info: RGB,
      encoding: { kind: "encapsulated", syntax: "1.2.840.10008.1.2.4.201", encode: htj2k(true) },
    },
    {
      // Process 4: a 12-bit DCT stream (SOF1, precision 12) of grey16, from libjpeg-turbo 3.
      name: "JPEG EXTENDED 12 BIT",
      info: { ...GREY16, bitsStored: 12 },
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.51",
        encode: () => codestream("jpeg12.jpg"),
        tolerance: 4,
      },
    },
    {
      // A baseline JPEG of grey8 recompressed by libjxl (the JPEG's bitstream kept).
      name: "JPEG XL RECOMPRESSED JPEG",
      info: GREY8,
      encoding: {
        kind: "encapsulated",
        syntax: "1.2.840.10008.1.2.4.111",
        encode: () => codestream("jxl-jpeg.jxl"),
        tolerance: 6,
      },
    },
  ];
  return specs.map((spec, i) => dicomFixture(`D${String(i + 1).padStart(2, "0")}`, spec));
}

// --- Pictures ----------------------------------------------------------------------------------

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const head = new Uint8Array(8);
  new DataView(head.buffer).setUint32(0, data.length);
  head.set(ascii(type), 4);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(concat([ascii(type), data])));
  return concat([head, data, crc]);
}

/** A picture fixture's PNG ({@link synthPng}) of the matrix's size. */
const png = (
  options: Omit<SynthPngOptions, "width" | "height">,
  pixel: (x: number, y: number) => readonly number[],
) => synthPng({ width: WIDTH, height: HEIGHT, ...options }, pixel);

export interface PictureFixture {
  /** The file name, which names the series in the worklist. */
  readonly name: string;
  readonly file: Uint8Array;
  readonly expected: readonly Expected[];
}

/** A grey level of `bits` bits (the grey PNG fixtures' pattern), and its 8-bit display value. */
const greyLevel = (x: number, y: number, bits: number) => (x + 2 * y) % (1 << bits);
const toEight = (value: number, bits: number) => Math.round((value * 255) / ((1 << bits) - 1));

function greyExpected(bits: number, tolerance = 0): Expected[] {
  return GREY_SAMPLES.map((pixel) => ({
    pixel,
    frame: 0,
    values: [toEight(greyLevel(pixel[0], pixel[1], Math.min(bits, 8)), Math.min(bits, 8))],
    tolerance,
  }));
}

function colourExpected(tolerance = 0): Expected[] {
  return COLOUR_SAMPLES.map((pixel) => ({
    pixel,
    frame: 0,
    values: colourAt(...pixel),
    tolerance,
  }));
}

/** A JPEG of the colour quadrants (or the 8-bit grey pattern), from libjpeg-turbo. */
async function jpegPicture(
  samples: Uint8Array,
  components: 1 | 3,
  { progressive = false, width = WIDTH, height = HEIGHT } = {},
): Promise<Uint8Array> {
  const { jpeg } = await loadCodecs();
  const encoder = new jpeg.JPEGEncoder();
  encoder.setQuality(95);
  if (progressive) encoder.setProgressive(true);
  return run(
    encoder,
    { width, height, bitsPerSample: 8, componentCount: components, isSigned: false },
    samples,
  );
}

/** The PNG and JPEG pictures: each colour type and bit depth, interlacing, progressive JPEG. */
export async function pictureMatrix(): Promise<PictureFixture[]> {
  const grey = (bits: number) => (x: number, y: number) => [greyLevel(x, y, bits)];
  const rgb = (x: number, y: number) => [...colourAt(x, y)];
  const greySamples = new Uint8Array(WIDTH * HEIGHT);
  const rgbSamples = new Uint8Array(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      greySamples[y * WIDTH + x] = greyLevel(x, y, 8) * 2;
      rgbSamples.set(colourAt(x, y), 3 * (y * WIDTH + x));
    }
  }
  return [
    {
      name: "grey-1.png",
      file: png({ colourType: 0, bitDepth: 1 }, grey(1)),
      expected: greyExpected(1),
    },
    {
      name: "grey-2.png",
      file: png({ colourType: 0, bitDepth: 2 }, grey(2)),
      expected: greyExpected(2),
    },
    {
      name: "grey-4.png",
      file: png({ colourType: 0, bitDepth: 4 }, grey(4)),
      expected: greyExpected(4),
    },
    {
      name: "grey-8.png",
      file: png({ colourType: 0, bitDepth: 8 }, grey(8)),
      expected: greyExpected(8),
    },
    {
      name: "grey-alpha.png",
      file: png({ colourType: 4, bitDepth: 8 }, (x, y) => [greyLevel(x, y, 8), 255]),
      expected: greyExpected(8),
    },
    { name: "rgb.png", file: png({ colourType: 2, bitDepth: 8 }, rgb), expected: colourExpected() },
    {
      name: "rgb-adam7.png",
      file: png({ colourType: 2, bitDepth: 8, interlaced: true }, rgb),
      expected: colourExpected(),
    },
    {
      name: "rgba.png",
      file: png({ colourType: 6, bitDepth: 8 }, (x, y) => [...colourAt(x, y), 255]),
      expected: colourExpected(),
    },
    {
      name: "palette.png",
      file: png({ colourType: 3, bitDepth: 2, palette: QUADRANTS }, (x, y) => [quadrantOf(x, y)]),
      expected: colourExpected(),
    },
    {
      name: "grey.jpg",
      file: await jpegPicture(greySamples, 1),
      expected: GREY_SAMPLES.map((pixel) => ({
        pixel,
        frame: 0,
        values: [greyLevel(pixel[0], pixel[1], 8) * 2],
        tolerance: 8,
      })),
    },
    {
      name: "colour.jpg",
      file: await jpegPicture(rgbSamples, 3),
      expected: colourExpected(10),
    },
    {
      name: "progressive.jpg",
      file: await jpegPicture(rgbSamples, 3, { progressive: true }),
      expected: colourExpected(10),
    },
  ];
}

// --- EXIF orientations -----------------------------------------------------------------------

/** What the orientation pictures hold: grey, a red marker top-left, a blue one top-right. */
export const ORIENTED = {
  width: 64,
  height: 32,
  red: [220, 30, 30],
  blue: [30, 30, 220],
  /** The markers' centres in the stored file. */
  redAt: [5, 4] as const,
  blueAt: [58, 4] as const,
} as const;

/**
 * Where stored pixel (x, y) shows for EXIF orientation `o` (TIFF 6.0): its column and row in the
 * displayed picture.
 */
export function displayed(o: number, [x, y]: readonly [number, number]): [number, number] {
  const { width: w, height: h } = ORIENTED;
  switch (o) {
    case 2:
      return [w - 1 - x, y];
    case 3:
      return [w - 1 - x, h - 1 - y];
    case 4:
      return [x, h - 1 - y];
    case 5:
      return [y, x];
    case 6:
      return [h - 1 - y, x];
    case 7:
      return [h - 1 - y, w - 1 - x];
    case 8:
      return [y, w - 1 - x];
    default:
      return [x, y];
  }
}

/** The displayed picture's size for orientation `o`: turned a quarter for 5 to 8. */
export const displayedSize = (o: number): [number, number] =>
  o >= 5 ? [ORIENTED.height, ORIENTED.width] : [ORIENTED.width, ORIENTED.height];

function orientedSamples(): Uint8Array {
  const { width, height, red, blue } = ORIENTED;
  const out = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rgb = y < 8 && x < 12 ? red : y < 8 && x >= width - 12 ? blue : [128, 128, 128];
      out.set(rgb, 3 * (y * width + x));
    }
  }
  return out;
}

/** A TIFF structure (little endian) of one IFD entry: Orientation `o`. */
function exifTiff(o: number): Uint8Array {
  const exif = new Uint8Array(26);
  const tiff = new DataView(exif.buffer);
  exif.set(ascii("II*\0"));
  tiff.setUint32(4, 8, true);
  tiff.setUint16(8, 1, true);
  tiff.setUint16(10, 0x0112, true);
  tiff.setUint16(12, 3, true);
  tiff.setUint32(14, 1, true);
  tiff.setUint16(18, o, true);
  return exif;
}

export interface OrientedFixture {
  readonly name: string;
  readonly orientation: number;
  readonly file: Uint8Array;
}

/**
 * The orientation pictures: orientations 1 to 4 as PNGs (an `eXIf` chunk), 5 to 8 as JPEGs (an
 * APP1 Exif segment after SOI), so both containers' EXIF paths run.
 */
export async function orientationMatrix(): Promise<OrientedFixture[]> {
  const { width, height } = ORIENTED;
  const samples = orientedSamples();
  const out: OrientedFixture[] = [];
  for (const o of [1, 2, 3, 4]) {
    const pixel = (x: number, y: number) => [
      ...samples.subarray(3 * (y * width + x), 3 * (y * width + x) + 3),
    ];
    const file = pngOriented(pixel, o);
    out.push({ name: `oriented-${o}.png`, orientation: o, file });
  }
  const { jpeg } = await loadCodecs();
  for (const o of [5, 6, 7, 8]) {
    const encoder = new jpeg.JPEGEncoder();
    encoder.setQuality(100);
    const bitstream = run(
      encoder,
      { width, height, bitsPerSample: 8, componentCount: 3, isSigned: false },
      samples,
    );
    const payload = concat([ascii("Exif\0\0"), exifTiff(o)]);
    const app1 = concat([
      new Uint8Array([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]),
      payload,
    ]);
    const file = concat([bitstream.subarray(0, 2), app1, bitstream.subarray(2)]);
    out.push({ name: `oriented-${o}.jpg`, orientation: o, file });
  }
  return out;
}

function pngOriented(pixel: (x: number, y: number) => number[], o: number): Uint8Array {
  const { width, height } = ORIENTED;
  const raw = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (1 + width * 3) + 1 + 3 * x);
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 2;
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("eXIf", exifTiff(o)),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", new Uint8Array()),
  ]);
}
