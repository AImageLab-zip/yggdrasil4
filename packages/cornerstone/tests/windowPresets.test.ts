import { type Types, utilities } from "@cornerstonejs/core";
import { describe, expect, it } from "vitest";
import { pixelSpan, wholeByte } from "../src/StackViewer.tsx";
import { windowPresets } from "../src/stack.ts";
import { voxelRange } from "../src/volumeFile.ts";
import { appliedPreset, exactWindow } from "../src/WindowPresets.tsx";

describe("voxelRange", () => {
  /** `count` voxels: a share of them at `air`, the rest spread from `low` to `high`. */
  const volume = (count: number, airShare: number, air: number, low: number, high: number) =>
    Float32Array.from({ length: count }, (_, i) =>
      i < count * airShare ? air : low + ((high - low) * i) / count,
    );

  it("reads a CT or cone-beam CT file in Hounsfield units", () => {
    // A CBCT as ToothFairy3 stores it: air at -1000, bone and teeth above 1000.
    const cbct = voxelRange(volume(10_000, 0.3, -1000, -500, 3000));
    expect(cbct.range[0]).toBe(-1000);
    expect(cbct.hounsfield).toBe(true);
    // Padding outside the field of view at -3024, air inside it.
    expect(voxelRange(volume(10_000, 0.2, -1000, -3024, 2000)).hounsfield).toBe(true);
  });

  it("does not read an MRI, a phase map or a file without air as Hounsfield units", () => {
    const mri = voxelRange(volume(10_000, 0, 0, 0, 1200));
    expect(mri.range[0]).toBe(0);
    expect(mri.hounsfield).toBe(false);
    expect(voxelRange(volume(10_000, 0.1, -1000, -4096, 4095)).hounsfield).toBe(false);
    expect(voxelRange(volume(10_000, 0, 0, -50, 1500)).hounsfield).toBe(false);
    expect(voxelRange(new Float32Array()).hounsfield).toBe(false);
  });

  it("opens an MRI whose row length divides the sample stride on its anatomy, not one column", () => {
    // 176 × 256 × 256 voxels, as a sagittal T1 (OpenNeuro ds000102): a fixed stride of 176 read
    // only the first column, background noise from 0 to 27, and opened at a window of 0 to 27.
    const [width, rows] = [176, 256 * 256];
    const t1 = new Int16Array(width * rows);
    for (let i = 0; i < t1.length; i++) t1[i] = i % width < 40 ? i % 28 : 300 + (i % 100);
    const [low, high] = voxelRange(t1).window;
    expect(low).toBeLessThan(28);
    expect(high).toBeGreaterThan(300);
  });

  it("opens a skull-stripped MRI on the brain, leaving out the background's zeros", () => {
    // 80% background at 0, the brain from 100 to 1100: the window is the brain's.
    const stripped = Float32Array.from({ length: 50_000 }, (_, i) =>
      i % 5 === 0 ? 100 + (i % 1000) : 0,
    );
    const [low, high] = voxelRange(stripped).window;
    expect(low).toBeGreaterThanOrEqual(100);
    expect(high).toBeGreaterThan(1000);
  });
});

describe("appliedPreset", () => {
  const presets = windowPresets("CT");

  it("selects the preset chosen while the window is the one it set", () => {
    const chosen = { id: "image", window: { width: 4000, center: 1000 } };
    expect(appliedPreset(presets, { width: 4000, center: 1000 }, chosen)).toBe("image");
    // Window/level moved it: nothing is selected.
    expect(appliedPreset(presets, { width: 3000, center: 900 }, chosen)).toBeNull();
  });

  it("selects a preset whose values the window has", () => {
    expect(appliedPreset(presets, { width: 1800, center: 400 }, null)).toBe("bone");
    expect(appliedPreset(presets, { width: 1500, center: -600 }, null)).toBe("lung");
    expect(appliedPreset(presets, undefined, null)).toBeNull();
  });
});

describe("exactWindow", () => {
  it("gives back the same range when opened again (the overlay rounds it)", () => {
    for (const [lower, upper] of [
      [0, 3000],
      [0, 1000],
      [-1024, 3071],
      [0, 255],
    ] as const) {
      const { width, center } = exactWindow({ lower, upper });
      expect(utilities.windowLevel.toLowHighRange(width, center)).toEqual({ lower, upper });
    }
  });
});

describe("wholeByte", () => {
  it("is an 8-bit picture's opening window, not a window someone chose", () => {
    expect(wholeByte({ lower: 0, upper: 255 })).toBe(true);
    expect(wholeByte({ lower: 0, upper: 256 })).toBe(true);
    expect(wholeByte({ lower: 20, upper: 200 })).toBe(false);
    expect(wholeByte({ lower: -160, upper: 240 })).toBe(false);
  });
});

describe("pixelSpan", () => {
  const image = (fields: Record<string, unknown>) => fields as unknown as Types.IImage;
  it("is the image's value range in the values the brush reads", () => {
    expect(pixelSpan(image({ minPixelValue: 0, maxPixelValue: 255 }))).toBe(255);
    // Stored values with a slope not applied yet; applied ones as they are.
    expect(pixelSpan(image({ minPixelValue: 0, maxPixelValue: 100, slope: 2 }))).toBe(200);
    expect(
      pixelSpan(
        image({ minPixelValue: 0, maxPixelValue: 100, slope: 2, preScale: { scaled: true } }),
      ),
    ).toBe(100);
    expect(pixelSpan(image({ color: true }))).toBe(255);
    expect(pixelSpan(image({}))).toBeUndefined();
    expect(pixelSpan(undefined)).toBeUndefined();
  });
});
