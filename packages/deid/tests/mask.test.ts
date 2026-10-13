import { inflateSync } from "node:zlib";
import type { DicomDict, DicomElement } from "dcmjs";
import { describe, expect, it } from "vitest";
import {
  GREY16_PNG,
  grey16Png,
  synthPng,
  ultrasoundDicom,
  ultrasoundValue,
} from "../../../scripts/seed/synthetic.ts";
import {
  checkedMasks,
  DeidError,
  deidentifyPart10,
  deidentifyPng,
  dicomMaskProblem,
  maskDicom,
  maskPng,
  type PixelRect,
  pngMaskProblem,
  readPart10,
} from "../src/index.ts";
import { uidKey } from "./helpers.ts";

const BAND: PixelRect = { x: 0, y: 0, width: 64, height: 8 };

const inside = (masks: readonly PixelRect[], x: number, y: number) =>
  masks.some((m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);

const element = (vr: string, value: unknown): DicomElement => ({ vr, Value: [value] });

/** A parsed instance of native pixel data, with the attributes masks read. */
function instance(options: {
  readonly photometric: string;
  readonly rows?: number;
  readonly columns?: number;
  readonly samples?: number;
  readonly allocated?: 8 | 16;
  readonly stored?: number;
  readonly signed?: boolean;
  readonly planar?: boolean;
  readonly frames?: number;
  readonly syntax?: string;
  readonly fill?: number;
}): DicomDict {
  const { rows = 4, columns = 6, samples = 1, allocated = 16, frames = 1 } = options;
  const buffer = new ArrayBuffer(rows * columns * samples * frames * (allocated / 8));
  new Uint8Array(buffer).fill(options.fill ?? 0x11);
  return {
    meta: { "00020010": element("UI", options.syntax ?? "1.2.840.10008.1.2.1") },
    dict: {
      "00280002": element("US", samples),
      "00280004": element("CS", options.photometric),
      ...(options.planar === undefined
        ? {}
        : { "00280006": element("US", options.planar ? 1 : 0) }),
      ...(frames > 1 ? { "00280008": element("IS", String(frames)) } : {}),
      "00280010": element("US", rows),
      "00280011": element("US", columns),
      "00280100": element("US", allocated),
      "00280101": element("US", options.stored ?? allocated),
      "00280103": element("US", options.signed ? 1 : 0),
      "7FE00010": { vr: allocated === 16 ? "OW" : "OB", Value: [buffer] },
    },
  } as unknown as DicomDict;
}

const pixelData = (dicom: DicomDict) => dicom.dict["7FE00010"]?.Value?.[0] as ArrayBuffer;

describe("checkedMasks", () => {
  it("refuses fractions, negatives, empty and too many masks", () => {
    expect(checkedMasks([{ x: 1, y: 2, width: 3, height: 4 }])).toHaveLength(1);
    for (const bad of [
      { x: 0.5, y: 0, width: 1, height: 1 },
      { x: -1, y: 0, width: 1, height: 1 },
      { x: 0, y: 0, width: 0, height: 1 },
      { x: 0, y: 0, width: 70_000, height: 1 },
    ]) {
      expect(() => checkedMasks([bad])).toThrow(DeidError);
    }
    expect(() => checkedMasks(Array.from({ length: 65 }, () => BAND))).toThrow(/At most 64/);
  });
});

describe("maskDicom", () => {
  it("blacks out every frame of a de-identified instance, and nothing else", async () => {
    const file = ultrasoundDicom("Rossi^Maria", { frames: 3 });
    const masks = [BAND, { x: 60, y: 40, width: 10, height: 20 }];
    const result = await deidentifyPart10(
      file,
      { profile: "ps3.15-basic", options: [], uidKey, dateShiftDays: 0, pseudonym: "P-1" },
      masks,
    );
    const pixels = new Uint8Array(pixelData(readPart10(result.bytes)));
    expect(pixels).toHaveLength(64 * 48 * 3);
    for (let f = 0; f < 3; f++) {
      for (let y = 0; y < 48; y++) {
        for (let x = 0; x < 64; x++) {
          const expected = inside(masks, x, y) ? 0 : y < 8 ? 255 : ultrasoundValue(x, y, f);
          expect(pixels[(f * 48 + y) * 64 + x]).toBe(expected);
        }
      }
    }
    // Without masks the band stays.
    const plain = await deidentifyPart10(file, {
      profile: "ps3.15-basic",
      options: [],
      uidKey,
      dateShiftDays: 0,
      pseudonym: "P-1",
    });
    expect(new Uint8Array(pixelData(readPart10(plain.bytes)))[0]).toBe(255);
  });

  it("writes black as each photometric interpretation shows it", () => {
    const mask = [{ x: 1, y: 1, width: 2, height: 1 }];
    const read16 = (dicom: DicomDict, sample: number) =>
      new DataView(pixelData(dicom)).getInt16(sample * 2, true);

    const signed = instance({ photometric: "MONOCHROME2", stored: 12, signed: true });
    maskDicom(signed, mask);
    expect([read16(signed, 7), read16(signed, 8), read16(signed, 9)]).toEqual([
      -2048, -2048, 0x1111,
    ]);

    const unsigned = instance({ photometric: "MONOCHROME2", stored: 12 });
    maskDicom(unsigned, mask);
    expect(read16(unsigned, 7)).toBe(0);

    const inverted = instance({ photometric: "MONOCHROME1", stored: 10 });
    maskDicom(inverted, mask);
    expect(read16(inverted, 7)).toBe(1023);

    const rgb = instance({ photometric: "RGB", samples: 3, allocated: 8 });
    maskDicom(rgb, mask);
    const bytes = new Uint8Array(pixelData(rgb));
    expect(Array.from(bytes.subarray(21, 27))).toEqual([0, 0, 0, 0, 0, 0]);
    expect(bytes[27]).toBe(0x11);

    const planar = instance({
      photometric: "RGB",
      samples: 3,
      allocated: 8,
      planar: true,
      frames: 2,
    });
    maskDicom(planar, mask);
    const planes = new Uint8Array(pixelData(planar));
    // Pixel 7 of each plane of each frame.
    for (const at of [7, 31, 55, 79, 103, 127]) expect(planes[at]).toBe(0);
    expect(planes[6]).toBe(0x11);

    const ybr = instance({ photometric: "YBR_FULL", samples: 3, allocated: 8 });
    maskDicom(ybr, mask);
    expect(Array.from(new Uint8Array(pixelData(ybr)).subarray(21, 24))).toEqual([0, 128, 128]);
  });

  it("clips masks to the image", () => {
    const dicom = instance({ photometric: "MONOCHROME2", allocated: 8 });
    maskDicom(dicom, [{ x: 5, y: 3, width: 100, height: 100 }]);
    const bytes = new Uint8Array(pixelData(dicom));
    expect(bytes[23]).toBe(0);
    expect(bytes[22]).toBe(0x11);
    maskDicom(dicom, [{ x: 50, y: 50, width: 1, height: 1 }]);
  });

  it("refuses compressed pixels and layouts it does not handle", () => {
    const compressed = instance({ photometric: "MONOCHROME2", syntax: "1.2.840.10008.1.2.4.50" });
    expect(dicomMaskProblem(compressed)).toBe("compressed");
    expect(() => maskDicom(compressed, [BAND])).toThrow(/compressed/);
    const palette = instance({ photometric: "PALETTE COLOR", allocated: 8 });
    expect(dicomMaskProblem(palette)).toBe("layout");
    const subsampled = instance({ photometric: "YBR_FULL_422", samples: 3, allocated: 8 });
    expect(dicomMaskProblem(subsampled)).toBe("layout");
    expect(dicomMaskProblem(instance({ photometric: "RGB", samples: 3 }))).toBeUndefined();
    // No masks, nothing checked.
    maskDicom(compressed, []);
  });
});

/** A PNG's samples, its filters reversed (non-interlaced, 8 or 16 bits). */
function pngSamples(png: Uint8Array): { width: number; height: number; raw: Uint8Array } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const depth = png[24] ?? 0;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[png[25] ?? 0] ?? 0;
  const parts: Uint8Array[] = [];
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    if (Buffer.from(png.subarray(at + 4, at + 8)).toString() === "IDAT") {
      parts.push(png.subarray(at + 8, at + 8 + length));
    }
    at += 12 + length;
  }
  const data = new Uint8Array(inflateSync(Buffer.concat(parts)));
  const bpp = (channels * depth) / 8;
  const stride = width * bpp;
  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = data[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = data[y * (stride + 1) + 1 + i] ?? 0;
      const a = i >= bpp ? (raw[y * stride + i - bpp] ?? 0) : 0;
      const b = y > 0 ? (raw[(y - 1) * stride + i] ?? 0) : 0;
      const c = i >= bpp && y > 0 ? (raw[(y - 1) * stride + i - bpp] ?? 0) : 0;
      const p = a + b - c;
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      raw[y * stride + i] = (x + ([0, a, b, (a + b) >> 1, paeth][filter ?? 0] ?? 0)) & 0xff;
    }
  }
  return { width, height, raw };
}

describe("maskPng", () => {
  const masks = [{ x: 2, y: 1, width: 3, height: 2 }];

  it("blacks out RGBA pixels, opaque, and keeps the rest exactly", () => {
    const pixel = (x: number, y: number) => [x * 10, y * 20, (x + y) * 5, 100 + x];
    const png = deidentifyPng(
      synthPng({ width: 8, height: 6, colourType: 6, bitDepth: 8 }, pixel),
    ).bytes;
    const masked = maskPng(png, masks);
    const { raw } = pngSamples(masked);
    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 8; x++) {
        const expected = inside(masks, x, y) ? [0, 0, 0, 255] : pixel(x, y);
        expect(Array.from(raw.subarray((y * 8 + x) * 4, (y * 8 + x + 1) * 4))).toEqual(expected);
      }
    }
    // Chunks other than the image data are kept; a PNG decoder's checks pass.
    expect(deidentifyPng(masked).changes).toEqual([]);
    expect(maskPng(png, [])).toBe(png);
  });

  it("uses the darkest palette entry and 16-bit black", () => {
    const palette = [
      [200, 200, 200],
      [10, 20, 5],
      [0, 0, 255],
    ] as const;
    const indexed = synthPng({ width: 8, height: 6, colourType: 3, bitDepth: 8, palette }, (x) => [
      x % 3,
    ]);
    const { raw } = pngSamples(maskPng(indexed, masks));
    expect(raw[1 * 8 + 2]).toBe(1);
    expect(raw[1 * 8 + 1]).toBe(1 % 3);
    expect(raw[0]).toBe(0);

    const grey = pngSamples(maskPng(grey16Png(), masks));
    const at = (x: number, y: number) =>
      ((grey.raw[(y * GREY16_PNG.width + x) * 2] ?? 0) << 8) |
      (grey.raw[(y * GREY16_PNG.width + x) * 2 + 1] ?? 0);
    expect(at(2, 1)).toBe(0);
    expect(at(1, 1)).toBeGreaterThan(900);
  });

  it("refuses interlaced, animated and low bit depth PNGs", () => {
    expect(pngMaskProblem(grey16Png({ interlaced: true }))).toBe("layout");
    const low = synthPng({ width: 8, height: 6, colourType: 0, bitDepth: 4 }, () => [3]);
    expect(pngMaskProblem(low)).toBe("layout");
    expect(() => maskPng(low, masks)).toThrow(/4 bits/);
    expect(pngMaskProblem(grey16Png())).toBeUndefined();
  });
});
