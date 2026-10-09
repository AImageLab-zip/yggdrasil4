// WP-68: 16-bit PNGs at full depth, orientation letters from Patient Orientation, and linked
// navigation of stacks (nearest image by position, or by index).
import type { ViewerAsset } from "@yggdrasil/plugin-api";
import { GREY16_PNG, grey16Png, photoPng } from "@yggdrasil/scripts/synthetic";
import { describe, expect, it } from "vitest";
import { decodePng16, isPng16, PngError } from "../src/png16.ts";
import {
  imageAtFraction,
  nearestImage,
  patientOrientationEdges,
  stackFraction,
  stackImages,
  stackPlanes,
  type Vec3,
} from "../src/stack.ts";

describe("decodePng16", () => {
  const { width, height, left, right } = GREY16_PNG;
  const expected = (x: number, y: number) =>
    (x < width / 2 ? left : right) + Math.round(((y - height / 2) / height) * 16);

  it.each([false, true])("keeps 16 bits per sample (interlaced: %s)", async (interlaced) => {
    const png = grey16Png({ interlaced });
    expect(isPng16(png)).toBe(true);
    const image = await decodePng16(png);
    expect(image).toMatchObject({ width, height, samples: 1 });
    expect(image.pixels).toBeInstanceOf(Uint16Array);
    for (const [x, y] of [
      [0, 0],
      [width - 1, 0],
      [5, 17],
      [width / 2, height - 1],
      [width - 3, 9],
    ] as const) {
      expect(image.pixels[y * width + x]).toBe(expected(x, y));
    }
    expect(Math.max(...image.pixels)).toBeGreaterThan(255);
  });

  it("leaves 8-bit PNGs to the browser's decoder", () => {
    expect(isPng16(photoPng(4, 4))).toBe(false);
  });

  it("refuses truncated image data", async () => {
    const png = grey16Png();
    // Cut inside the IDAT chunk: the chunk is truncated.
    await expect(decodePng16(png.subarray(0, png.length - 40))).rejects.toBeInstanceOf(PngError);
  });
});

describe("patientOrientationEdges", () => {
  const rows: Vec3 = [1, 0, 0];
  const columns: Vec3 = [0, 1, 0];
  // Cornerstone's default stack camera: up is −y (the image's first row), the normal −z.
  const up: Vec3 = [0, -1, 0];
  const normal: Vec3 = [0, 0, -1];

  it("puts the row direction on the right and the column direction at the bottom", () => {
    // A chest PA radiograph: rows towards the patient's left, columns towards the feet.
    expect(patientOrientationEdges(["L", "F"], rows, columns, up, normal)).toEqual({
      top: "S",
      bottom: "I",
      left: "R",
      right: "L",
    });
    expect(patientOrientationEdges(["AL", "H"], rows, columns, up, normal)).toMatchObject({
      left: "PR",
      right: "AL",
      bottom: "S",
      top: "I",
    });
  });

  it("follows a turned camera", () => {
    // Turned a quarter: the image's rows now run down the screen.
    const turned = patientOrientationEdges(["L", "F"], rows, columns, [-1, 0, 0], normal);
    expect(turned).toEqual({ top: "R", bottom: "L", left: "I", right: "S" });
  });
});

describe("linked stacks", () => {
  const asset = (id: string, z: number | undefined): ViewerAsset => ({
    id,
    meta: {
      kind: "asset",
      format: "dicom",
      mediaType: "application/dicom",
      dicom: {
        rows: 4,
        columns: 4,
        pixelSpacing: [2, 2],
        ...(z === undefined
          ? {}
          : { imagePositionPatient: [0, 0, z], imageOrientationPatient: [1, 0, 0, 0, 1, 0] }),
      },
    },
  });

  it("finds the nearest image to a patient point", () => {
    const assets = [asset("a", 10), asset("b", 0), asset("c", 5)];
    const images = stackImages(assets);
    const planes = stackPlanes(assets, images);
    expect(planes?.map(({ centre }) => centre)).toEqual([
      [3, 3, 0],
      [3, 3, 5],
      [3, 3, 10],
    ]);
    if (!planes) throw new Error("no planes");
    expect(images[nearestImage(planes, [50, -20, 6])]?.assetId).toBe("c");
    expect(images[nearestImage(planes, [0, 0, 100])]?.assetId).toBe("a");
  });

  it("has no planes without positions, and goes by index", () => {
    const assets = [asset("a", undefined), asset("b", undefined), asset("c", undefined)];
    expect(stackPlanes(assets, stackImages(assets))).toBeNull();
    expect(imageAtFraction(stackFraction(1, 3), 5)).toBe(2);
    expect(imageAtFraction(1, 5)).toBe(4);
    expect(imageAtFraction(stackFraction(0, 1), 5)).toBe(0);
  });
});
