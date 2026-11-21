import type { ViewerAsset } from "@yggdrasil/plugin-api";
import { describe, expect, it } from "vitest";
import { sideBySideGrid, sideBySideSuits } from "../src/SideBySide.tsx";

const picture = (id: string, meta: Partial<ViewerAsset["meta"]> = {}): ViewerAsset => ({
  id,
  meta: { kind: "asset", format: "png", mediaType: "image/png", ...meta },
});

describe("side by side", () => {
  it("suits two to four pictures", () => {
    expect(sideBySideSuits([picture("a")])).toBe(false);
    expect(sideBySideSuits([picture("a"), picture("b")])).toBe(true);
    expect(sideBySideSuits(["a", "b", "c", "d"].map((id) => picture(id)))).toBe(true);
    expect(sideBySideSuits(["a", "b", "c", "d", "e"].map((id) => picture(id)))).toBe(false);
  });

  it("does not suit videos or multi-frame instances", () => {
    const frames = picture("m", {
      format: "dicom",
      mediaType: "application/dicom",
      dicom: { frames: 3 },
    } as Partial<ViewerAsset["meta"]>);
    expect(sideBySideSuits([picture("a"), frames])).toBe(false);
  });

  it("lays two or three in a row and four in two rows", () => {
    expect(sideBySideGrid(2)).toEqual({ rows: 1, columns: 2 });
    expect(sideBySideGrid(3)).toEqual({ rows: 1, columns: 3 });
    expect(sideBySideGrid(4)).toEqual({ rows: 2, columns: 2 });
  });
});
