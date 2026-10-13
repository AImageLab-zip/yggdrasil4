import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeHeic } from "../src/heic-decode.ts";
import { deidentifyHeic } from "../src/index.ts";

/**
 * `heic/photo.heic`: made with ImageMagick 7 and libheif 1.21 (x265) from a 64 × 48 JPEG whose
 * pixels are (4x, 5y, 128), with EXIF (Make "SyntheticCam", Artist "Rossi Maria", a date and GPS
 * coordinates) and XMP (dc:creator "Rossi Maria"). ImageMagick wrote an Exif item, an XMP `mime`
 * item and a clean aperture (`clap`) property.
 */
const PHOTO = new Uint8Array(readFileSync(new URL("./heic/photo.heic", import.meta.url)));

const IDENTIFYING = ["SyntheticCam", "Rossi", "2024:03:01", "xmpmeta"];
const leaks = (bytes: Uint8Array) => {
  const text = Buffer.from(bytes).toString("latin1");
  return IDENTIFYING.filter((word) => text.includes(word));
};

const u32 = (value: number) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
};
const box = (type: string, body: Uint8Array) =>
  Uint8Array.from([...u32(8 + body.length), ...new TextEncoder().encode(type), ...body]);

describe("deidentifyHeic", () => {
  it("empties Exif and XMP in place and keeps the image", async () => {
    expect(leaks(PHOTO)).toEqual(IDENTIFYING);
    const result = deidentifyHeic(PHOTO);
    expect(leaks(result.bytes)).toEqual([]);
    expect(result.bytes.length).toBe(PHOTO.length);
    expect(result.changes).toEqual([
      { field: "Exif", action: "Z" },
      { field: "XMP", action: "Z" },
    ]);
    expect(result.riskFlags).toEqual(["photo"]);
    expect([result.width, result.height]).toEqual([64, 48]);
    expect(result).not.toHaveProperty("orientation");
    // The input is not changed.
    expect(leaks(PHOTO)).toEqual(IDENTIFYING);

    const before = await decodeHeic(PHOTO);
    const after = await decodeHeic(result.bytes);
    expect([after.width, after.height]).toEqual([64, 48]);
    expect(after.rgba).toEqual(before.rgba);
    // Lossy, but near the source's (4x, 5y, 128).
    const at = (x: number, y: number) =>
      Array.from(after.rgba.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4));
    const [r = 0, g = 0, b = 0, a] = at(20, 10);
    expect(Math.abs(r - 80)).toBeLessThan(12);
    expect(Math.abs(g - 50)).toBeLessThan(12);
    expect(Math.abs(b - 128)).toBeLessThan(12);
    expect(a).toBe(255);
  });

  it("turns unknown boxes into free boxes", () => {
    const extra = box("uuid", new TextEncoder().encode("0123456789abcdefRossi Maria"));
    const result = deidentifyHeic(Uint8Array.from([...PHOTO, ...extra]));
    expect(leaks(result.bytes)).toEqual([]);
    expect(Buffer.from(result.bytes.subarray(PHOTO.length + 4, PHOTO.length + 8)).toString()).toBe(
      "free",
    );
    expect(result.changes).toContainEqual({ field: "uuid box", action: "X" });
  });

  it("refuses image sequences and other HEIF files", () => {
    const sequence = Uint8Array.from([...PHOTO, ...box("moov", new Uint8Array(8))]);
    expect(() => deidentifyHeic(sequence)).toThrow(/sequences/);
    const avif = PHOTO.slice();
    // Every brand of the file type box becomes `avif`.
    for (let at = 8; at < 28; at += 4) {
      if (at !== 12) avif.set(new TextEncoder().encode("avif"), at);
    }
    expect(() => deidentifyHeic(avif)).toThrow(/HEIC/);
    expect(() => deidentifyHeic(PHOTO.subarray(0, 40))).toThrow();
  });

  it("refuses unreadable files when decoding", async () => {
    await expect(decodeHeic(new Uint8Array(64))).rejects.toThrow();
  });
});
