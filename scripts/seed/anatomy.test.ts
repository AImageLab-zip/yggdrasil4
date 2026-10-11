import { describe, expect, it } from "vitest";
import { chestSegment, LESION_PHOTO, lesionOutline } from "./anatomy.ts";

describe("synthetic anatomy", () => {
  it("segments the liver and its lesion where the CT draws them", () => {
    expect(chestSegment(-82, -20, -82)).toBe(2);
    expect(chestSegment(-40, 0, -80)).toBe(1);
    // The heart, the left lung and the spleen are not liver.
    expect(chestSegment(18, -26, 26)).toBe(0);
    expect(chestSegment(70, 14, 60)).toBe(0);
    expect(chestSegment(92, 50, -58)).toBe(0);
  });

  it("outlines the photo's lesion as a closed ring inside the picture", () => {
    const ring = lesionOutline(32);
    expect(ring).toHaveLength(33);
    expect(ring[32]).toEqual(ring[0]);
    for (const [x, y] of ring) {
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(LESION_PHOTO.width);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(LESION_PHOTO.height);
    }
    expect(lesionOutline(32)).toEqual(ring);
  });
});
