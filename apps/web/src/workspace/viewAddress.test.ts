import { describe, expect, it } from "vitest";
import {
  addressView,
  parseCells,
  parseView,
  viewerView,
  withCell,
  withoutView,
} from "./viewAddress.ts";

describe("the view in the address", () => {
  it("reads links made before zoom and pan unchanged", () => {
    expect(parseView({ slice: 12, w: 400, l: 40 })).toEqual({ slice: 12, w: 400, l: 40 });
    expect(parseView({ slice: "12", w: "400", l: "40" })).toEqual({ slice: 12, w: 400, l: 40 });
    // A window needs both keys, a slice counts from 1.
    expect(parseView({ slice: 0, w: 400 })).toEqual({});
    expect(viewerView(parseView({ slice: 3 }))).toEqual({ slice: 3 });
  });

  it("keeps the zoom and pan within bounds, the pan only as a pair", () => {
    expect(parseView({ z: 2.5, x: -12.5, y: 3 })).toEqual({ z: 2.5, x: -12.5, y: 3 });
    expect(parseView({ z: 0, x: 4 })).toEqual({});
    expect(parseView({ z: 1000, x: "a", y: 1 })).toEqual({});
    expect(viewerView({ z: 2, x: 1, y: -1 })).toEqual({ zoom: 2, pan: [1, -1] });
    expect(viewerView({})).toBeUndefined();
  });

  it("writes a fitted, centred view without zoom or pan", () => {
    expect(
      addressView({ slice: 4, window: { width: 400, center: 40 }, zoom: 1, pan: [0, 0] }),
    ).toEqual({ slice: 4, w: 400, l: 40 });
    expect(addressView({ zoom: 1.5, pan: [2.5, 0] })).toEqual({ z: 1.5, x: 2.5, y: 0 });
    expect(withoutView({ slice: 4, z: 2, x: 1, y: 1, w: 1, l: 1, volume: 2 })).toEqual({
      volume: 2,
    });
  });

  it("reads and changes a hanging protocol's cells by position", () => {
    expect(parseCells([{ slice: 3, z: 2, x: 1, y: 1 }, null, { volume: 0 }])).toEqual([
      { slice: 3, z: 2, x: 1, y: 1 },
      null,
      { volume: 0 },
    ]);
    expect(parseCells([{ slice: -1 }, "x"])).toBeUndefined();
    expect(parseCells("cells")).toBeUndefined();
    expect(parseCells(Array.from({ length: 17 }, () => ({ slice: 1 })))).toBeUndefined();
    const cells = withCell(undefined, 2, () => ({ slice: 5 }));
    expect(cells).toEqual([null, null, { slice: 5 }]);
    expect(withCell(cells, 0, (cell) => ({ ...cell, z: 2 }))).toEqual([
      { z: 2 },
      null,
      { slice: 5 },
    ]);
    // A cell left with nothing drops off the end.
    expect(withCell(cells, 2, () => ({}))).toBeUndefined();
  });
});
