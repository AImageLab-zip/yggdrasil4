import { describe, expect, it } from "vitest";
import { bannerSizeOf, cropOf, generatedBanner } from "./banner.ts";

describe("cropOf", () => {
  it("takes the full width of a tall picture, moved from top to bottom", () => {
    expect(cropOf(1200, 900, 0)).toEqual({ x: 0, y: 0, width: 1200, height: 400 });
    expect(cropOf(1200, 900)).toEqual({ x: 0, y: 250, width: 1200, height: 400 });
    expect(cropOf(1200, 900, 1)).toEqual({ x: 0, y: 500, width: 1200, height: 400 });
  });

  it("takes the full height of a wide picture, moved from left to right", () => {
    expect(cropOf(4000, 1000, 0)).toEqual({ x: 0, y: 0, width: 3000, height: 1000 });
    expect(cropOf(4000, 1000, 1)).toEqual({ x: 1000, y: 0, width: 3000, height: 1000 });
    expect(cropOf(4000, 1000, 7)).toEqual(cropOf(4000, 1000, 1));
  });
});

describe("bannerSizeOf", () => {
  it("scales down to 1200 × 400 at most, never up", () => {
    expect(bannerSizeOf(cropOf(4000, 1000))).toEqual({ width: 1200, height: 400 });
    expect(bannerSizeOf(cropOf(600, 600))).toEqual({ width: 600, height: 200 });
  });
});

describe("generatedBanner", () => {
  it("is the same for the same title and modality, and takes the modality's hue", () => {
    const one = generatedBanner("Liver CT", "ygg.volume@1");
    expect(generatedBanner("Liver CT", "ygg.volume@1")).toEqual(one);
    expect(one.from).toMatch(/^hsl\((20[2-9]|21\d|22[0-2]) /);
    expect(generatedBanner("Liver CT", "ygg.video@1").from).not.toEqual(one.from);
    expect(generatedBanner("Brain MR", "ygg.volume@1").rings).not.toEqual(one.rings);
    expect(one.rings).toHaveLength(4);
  });
});
