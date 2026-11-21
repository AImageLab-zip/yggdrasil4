import type { VolumeGeometry } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import {
  applyDiff,
  bounded,
  DEFAULT_TOLERANCE,
  fillShape,
  GROW_LIMIT,
  growRange,
  growTolerance,
  interpolateMasks,
  interpolateSlices,
  isFillMode,
  Labelmap,
  LabelmapEdit,
  PointerValue,
  regionGrow,
  ruleOf,
  ShownValues,
  scaledTolerance,
  writable,
} from "../src/labelmaps.ts";

const geometry = (dimensions: [number, number, number], spacing: [number, number, number]) =>
  ({
    dimensions,
    spacing,
    origin: [0, 0, 0],
    direction: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  }) satisfies VolumeGeometry;

const index = ([i, j, k]: number[], [I, J]: readonly number[]) =>
  (i ?? 0) + (I ?? 0) * ((j ?? 0) + (J ?? 0) * (k ?? 0));

/** Paints a disc of radius `r` (mm) centred on (cx, cy) mm on slice k. */
function disc(map: Labelmap, k: number, cx: number, cy: number, r: number, value: number) {
  const [I, J] = map.geometry.dimensions;
  const [sx, sy] = map.geometry.spacing;
  for (let j = 0; j < J; j++) {
    for (let i = 0; i < I; i++) {
      if ((i * sx - cx) ** 2 + (j * sy - cy) ** 2 <= r * r)
        map.voxels[index([i, j, k], [I, J])] = value;
    }
  }
}

function area(map: Labelmap, k: number, value: number) {
  const [I, J] = map.geometry.dimensions;
  const [sx, sy] = map.geometry.spacing;
  let count = 0;
  for (let j = 0; j < J; j++) {
    for (let i = 0; i < I; i++) if (map.voxels[index([i, j, k], [I, J])] === value) count++;
  }
  return count * sx * sy;
}

describe("Labelmap", () => {
  it("picks its voxel type from the values it holds", () => {
    expect(Labelmap.empty(geometry([2, 2, 2], [1, 1, 1])).voxels).toBeInstanceOf(Uint8Array);
    expect(Labelmap.empty(geometry([2, 2, 2], [1, 1, 1]), 300).voxels).toBeInstanceOf(Uint16Array);
    expect(() => new Labelmap(geometry([2, 2, 2], [1, 1, 1]), new Uint8Array(7))).toThrow();
  });

  it("records edits as diffs that undo and redo", () => {
    const map = Labelmap.empty(geometry([4, 4, 1], [1, 1, 1]));
    map.voxels[0] = 2;
    let calls = 0;
    map.subscribe(() => calls++);
    const edit = new LabelmapEdit(map);
    expect(edit.set(0, 1)).toBe(true);
    edit.set(5, 1);
    edit.set(5, 3);
    edit.set(6, 1);
    edit.set(6, 0);
    const diff = edit.finish();
    expect(diff && [...diff.indices]).toEqual([0, 5]);
    expect(diff && [...diff.before]).toEqual([2, 0]);
    expect(diff && [...diff.after]).toEqual([1, 3]);
    if (!diff) throw new Error("no diff");
    applyDiff(map, diff, "before");
    expect([map.voxels[0], map.voxels[5]]).toEqual([2, 0]);
    applyDiff(map, diff, "after");
    expect([map.voxels[0], map.voxels[5]]).toEqual([1, 3]);
    expect(calls).toBe(2);
    expect(map.values()).toEqual([1, 3]);
    expect([...map.mapped(new Map([[3, 7]])).values()]).toEqual([7]);
    expect(new LabelmapEdit(map).finish()).toBeNull();
  });
});

describe("interpolateSlices", () => {
  it("blends the outlines of two slices into the slices between them", () => {
    const map = Labelmap.empty(geometry([64, 64, 11], [0.5, 0.5, 2]));
    disc(map, 0, 16, 16, 5, 1);
    disc(map, 10, 16, 16, 10, 1);
    const done = interpolateSlices(map, 1, 2);
    expect(done).toMatchObject({ filled: 9, from: 0, to: 10 });
    const diff = done?.diff;
    // Halfway, a disc of radius 7.5 mm.
    expect(area(map, 5, 1) / (Math.PI * 7.5 ** 2)).toBeCloseTo(1, 1);
    for (let k = 1; k < 10; k++) {
      expect(area(map, k, 1)).toBeGreaterThan(area(map, k - 1, 1) - 1e-9);
    }
    if (!diff) throw new Error("no diff");
    applyDiff(map, diff, "before");
    expect(area(map, 5, 1)).toBe(0);
  });

  it("follows the axis it is given and leaves other labels alone", () => {
    const map = Labelmap.empty(geometry([9, 9, 9], [1, 1, 1]));
    const [I, J] = map.geometry.dimensions;
    // Slices i = 0 and i = 8 each hold a 3×3 square of label 2 in the middle.
    for (const i of [0, 8]) {
      for (let j = 3; j <= 5; j++)
        for (let k = 3; k <= 5; k++) map.voxels[index([i, j, k], [I, J])] = 2;
    }
    map.voxels[index([4, 4, 4], [I, J])] = 1;
    interpolateSlices(map, 2, 0);
    expect(map.voxels[index([4, 3, 3], [I, J])]).toBe(2);
    expect(map.voxels[index([4, 4, 4], [I, J])]).toBe(1);
    expect(map.voxels[index([4, 1, 1], [I, J])]).toBe(0);
    expect(interpolateSlices(map, 3, 0)).toBeNull();
    // Done already: nothing more to fill.
    expect(interpolateSlices(map, 2, 0)).toBeNull();
  });

  it("fills nothing without empty slices between painted ones", () => {
    const map = Labelmap.empty(geometry([8, 8, 4], [1, 1, 1]));
    disc(map, 1, 4, 4, 2, 1);
    expect(interpolateSlices(map, 1, 2)).toBeNull();
    disc(map, 2, 4, 4, 2, 1);
    expect(interpolateSlices(map, 1, 2)).toBeNull();
  });
});

describe("the axis a label is painted across", () => {
  it("is the acquisition axis until painted, then the last one per label", () => {
    const map = Labelmap.empty(geometry([4, 4, 4], [1, 1, 1]));
    expect(map.axisOf(1)).toBe(2);
    map.paintedAcross(1, 0);
    map.paintedAcross(2, 1);
    map.paintedAcross(0, 1);
    expect(map.axisOf(1)).toBe(0);
    expect(map.axisOf(2)).toBe(1);
    expect(map.axisOf(3)).toBe(2);
  });
});

describe("growTolerance", () => {
  it("is in Hounsfield units on a CT, 100 until set", () => {
    const ct = { hounsfield: true, span: 4095 };
    expect(growTolerance({}, ct)).toBe(DEFAULT_TOLERANCE);
    expect(growTolerance({ tolerance: 40, toleranceShare: 0.5 }, ct)).toBe(40);
    expect(scaledTolerance(ct)).toBe(false);
  });

  it("follows the value range of other images, 8 % of it until set", () => {
    // An 8-bit picture: about 20, not 100, which would flood the frame.
    expect(growTolerance({}, { hounsfield: false, span: 255 })).toBe(20);
    expect(
      growTolerance({ tolerance: 300, toleranceShare: 0.1 }, { hounsfield: false, span: 3000 }),
    ).toBe(300);
    // A small range (values 0 to 1) steps by hundredths of it.
    expect(growTolerance({}, { hounsfield: false, span: 1 })).toBeCloseTo(0.08);
    expect(growTolerance({ toleranceShare: 2 }, { hounsfield: false, span: 255 })).toBe(255);
  });

  it("keeps the tolerance in values where the range is not known", () => {
    expect(growTolerance({ tolerance: 7 }, { hounsfield: false })).toBe(7);
    expect(growTolerance({ tolerance: 7 }, { hounsfield: false, span: 0 })).toBe(7);
    expect(growTolerance({}, null)).toBe(DEFAULT_TOLERANCE);
  });

  it("reports the values shown once per change", () => {
    const values = new ShownValues();
    let calls = 0;
    values.subscribe(() => calls++);
    values.set({ hounsfield: false, span: 255 });
    values.set({ hounsfield: false, span: 255 });
    values.set({ hounsfield: true, span: 255 });
    expect(calls).toBe(2);
    expect(values.get()).toEqual({ hounsfield: true, span: 255 });
  });
});

describe("growRange", () => {
  it("is the tool's range when it bounds anything, else the value pressed ± the tolerance", () => {
    expect(growRange({ range: { lower: 10, upper: 20 } }, 99)).toEqual({ lower: 10, upper: 20 });
    expect(growRange({ range: { lower: 10 } }, 99)).toEqual({
      lower: 10,
      upper: Number.POSITIVE_INFINITY,
    });
    // No range, or one open at both ends: never everything connected.
    expect(growRange({ range: {}, tolerance: 5 }, 40)).toEqual({ lower: 35, upper: 45 });
    expect(growRange({ range: null }, 0)).toEqual({
      lower: -DEFAULT_TOLERANCE,
      upper: DEFAULT_TOLERANCE,
    });
    expect(bounded({ lower: Number.NaN })).toBe(false);
    expect(bounded({ upper: 0 })).toBe(true);
  });
});

describe("PointerValue", () => {
  it("tells its listeners when the value under the pointer changes", () => {
    const pointer = new PointerValue();
    let calls = 0;
    const leave = pointer.subscribe(() => calls++);
    pointer.set({ value: 3, hounsfield: true });
    pointer.set({ value: 3, hounsfield: true });
    expect(calls).toBe(1);
    expect(pointer.get()).toEqual({ value: 3, hounsfield: true });
    pointer.set(null);
    expect(calls).toBe(2);
    leave();
    pointer.set({ value: 4, hounsfield: false });
    expect(calls).toBe(2);
  });
});

describe("interpolateMasks", () => {
  it("blends two frames' masks into the frames between, filling only background", () => {
    const grid = geometry([64, 64, 1], [0.5, 0.5, 1]);
    const a = Labelmap.empty(grid);
    const b = Labelmap.empty(grid);
    disc(a, 0, 16, 16, 5, 1);
    disc(b, 0, 16, 16, 10, 1);
    const middle = Labelmap.empty(grid);
    const other = Labelmap.empty(grid);
    // Another label in the way stays.
    other.voxels[index([32, 32, 0], [64, 64])] = 2;
    const diffs = interpolateMasks(a, b, 1, [
      { labelmap: middle, weight: 0.5 },
      { labelmap: other, weight: 0.5 },
    ]);
    expect(diffs?.every((diff) => diff !== null)).toBe(true);
    expect(area(middle, 0, 1) / (Math.PI * 7.5 ** 2)).toBeCloseTo(1, 1);
    expect(other.voxels[index([32, 32, 0], [64, 64])]).toBe(2);
    const [first] = diffs ?? [];
    if (!first) throw new Error("no diff");
    applyDiff(middle, first, "before");
    expect(area(middle, 0, 1)).toBe(0);
    // A label on one frame only, or another grid: nothing.
    expect(interpolateMasks(a, b, 2, [{ labelmap: middle, weight: 0.5 }])).toBeNull();
    const elsewhere = Labelmap.empty(geometry([32, 32, 1], [1, 1, 1]));
    expect(interpolateMasks(a, b, 1, [{ labelmap: elsewhere, weight: 0.5 }])).toBeNull();
  });
});

describe("region growing", () => {
  const dims: [number, number, number] = [20, 20, 10];
  const at = (i: number, j: number, k: number) => i + 20 * (j + 20 * k);
  /** A synthetic image: two balls of value 100 (radius 3) apart, and a rim of 150 round one. */
  const image = new Float32Array(20 * 20 * 10);
  const ball = (cx: number, cy: number, cz: number, r: number, value: number) => {
    for (let k = 0; k < 10; k++)
      for (let j = 0; j < 20; j++)
        for (let i = 0; i < 20; i++)
          if ((i - cx) ** 2 + (j - cy) ** 2 + (k - cz) ** 2 <= r * r) image[at(i, j, k)] = value;
  };
  ball(5, 5, 5, 4, 150);
  ball(5, 5, 5, 3, 100);
  ball(14, 14, 5, 3, 100);
  const inRange = (i: number, j: number, k: number) => {
    const value = image[at(i, j, k)] ?? 0;
    return value >= 90 && value <= 110;
  };
  const whole = { min: [0, 0, 0], max: [19, 19, 9] } as const;
  const expected = (keep: (i: number, j: number, k: number) => boolean) => {
    const out: number[] = [];
    for (let n = 0; n < image.length; n++) {
      const [i, j, k] = [n % 20, Math.floor(n / 20) % 20, Math.floor(n / 400)];
      if (keep(i, j, k)) out.push(n);
    }
    return out;
  };
  const painted = (map: Labelmap, value: number) =>
    [...map.voxels.keys()].filter((n) => map.voxels[n] === value);
  const firstBall = (i: number, j: number, k: number) =>
    (i - 5) ** 2 + (j - 5) ** 2 + (k - 5) ** 2 <= 9;

  it("fills exactly the connected voxels in range in 3D, and is undone in one step", () => {
    const map = Labelmap.empty(geometry(dims, [1, 1, 1]));
    // Another label already inside the ball, and one outside it: painting overwrites the first.
    map.voxels[at(5, 5, 5)] = 2;
    map.voxels[at(0, 0, 0)] = 2;
    const before = new Uint8Array(map.voxels);
    const edit = new LabelmapEdit(map);
    const count = regionGrow(edit, [5, 6, 5], 1, inRange, whole);
    const diff = edit.finish();
    const ball = expected(firstBall);
    expect(count).toBe(ball.length);
    expect(painted(map, 1)).toEqual(ball);
    // The other ball (same values, not connected) and the rim (out of range) stay as they were.
    expect(map.voxels[at(14, 14, 5)]).toBe(0);
    expect(map.voxels[at(5, 5, 9)]).toBe(0);
    expect(diff?.indices.length).toBe(ball.length);
    if (!diff) throw new Error("no diff");
    applyDiff(map, diff, "before");
    expect(map.voxels).toEqual(before);
    applyDiff(map, diff, "after");
    expect(painted(map, 1)).toEqual(ball);
  });

  it("keeps to one slice when the box is one voxel thick, and to a bounded box", () => {
    const map = Labelmap.empty(geometry(dims, [1, 1, 1]));
    const slice = regionGrow(new LabelmapEdit(map), [5, 5, 5], 1, inRange, {
      min: [0, 0, 5],
      max: [19, 19, 5],
    });
    expect(painted(map, 1)).toEqual(expected((i, j, k) => k === 5 && firstBall(i, j, k)));
    expect(slice).toBe(29);
    const other = Labelmap.empty(geometry(dims, [1, 1, 1]));
    regionGrow(new LabelmapEdit(other), [5, 5, 5], 3, inRange, {
      min: [4, 4, 4],
      max: [6, 6, 6],
    });
    expect(painted(other, 3)).toEqual(
      expected((i, j, k) => firstBall(i, j, k) && [i, j, k].every((c) => c >= 4 && c <= 6)),
    );
  });

  it("fills nothing from a seed out of range or outside the box", () => {
    const map = Labelmap.empty(geometry(dims, [1, 1, 1]));
    const edit = new LabelmapEdit(map);
    expect(regionGrow(edit, [0, 0, 0], 1, inRange, whole)).toBe(0);
    expect(regionGrow(edit, [5, 5, 5], 1, inRange, { min: [0, 0, 0], max: [3, 3, 3] })).toBe(0);
    expect(edit.finish()).toBeNull();
  });

  it("visits at most GROW_LIMIT voxels around the seed", () => {
    const big = Labelmap.empty(geometry([400, 400, 40], [1, 1, 1]));
    const count = regionGrow(new LabelmapEdit(big), [200, 200, 20], 1, () => true, {
      min: [0, 0, 0],
      max: [399, 399, 39],
    });
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(GROW_LIMIT);
  });

  it("an edit cancelled puts every voxel back", () => {
    const map = Labelmap.empty(geometry(dims, [1, 1, 1]));
    map.voxels[at(5, 5, 5)] = 2;
    const edit = new LabelmapEdit(map);
    regionGrow(edit, [5, 5, 5], 1, inRange, whole);
    edit.cancel();
    expect(painted(map, 2)).toEqual([at(5, 5, 5)]);
    expect(painted(map, 1)).toEqual([]);
    expect(edit.finish()).toBeNull();
  });
});

describe("fill shapes", () => {
  it("makes a rectangle from opposite corners, either way round", () => {
    const shape = fillShape("rectangle", [
      [6, 1],
      [3, 3],
      [2, 5],
    ]);
    expect(shape?.bounds).toEqual([2, 1, 6, 5]);
    expect(shape?.inside(2, 1)).toBe(true);
    expect(shape?.inside(4, 3)).toBe(true);
    expect(shape?.inside(6.1, 3)).toBe(false);
    expect(shape?.path).toBe("M2 1H6V5H2Z");
  });

  it("makes a circle centred on the press through the last point", () => {
    const shape = fillShape("circle", [
      [10, 10],
      [13, 14],
    ]);
    expect(shape?.bounds).toEqual([5, 5, 15, 15]);
    expect(shape?.inside(10, 15)).toBe(true);
    expect(shape?.inside(14, 14)).toBe(false);
  });

  it("closes a lasso through every point, even–odd", () => {
    // An L: the square [0, 4]² without its top right quarter.
    const shape = fillShape("lasso", [
      [0, 0],
      [2, 0],
      [2, 2],
      [4, 2],
      [4, 4],
      [0, 4],
    ]);
    expect(shape?.inside(1, 1)).toBe(true);
    expect(shape?.inside(3, 3)).toBe(true);
    expect(shape?.inside(3, 1)).toBe(false);
    expect(shape?.bounds).toEqual([0, 0, 4, 4]);
  });

  it("encloses nothing for a click or a line", () => {
    expect(fillShape("rectangle", [[1, 1]])).toBeNull();
    expect(
      fillShape("rectangle", [
        [1, 1],
        [1, 5],
      ]),
    ).toBeNull();
    expect(fillShape("circle", [[1, 1]])).toBeNull();
    expect(
      fillShape("lasso", [
        [0, 0],
        [1, 1],
        [2, 2],
      ]),
    ).toBeNull();
    expect(fillShape("lasso", [])).toBeNull();
  });

  it("tells fill modes from the brush's others", () => {
    expect(["lasso", "rectangle", "circle"].every((m) => isFillMode(m as never))).toBe(true);
    expect(["brush", "eraser", "grow"].some((m) => isFillMode(m as never))).toBe(false);
  });
});

describe("paint over other classes", () => {
  const grid = geometry([8, 8, 1], [1, 1, 1]);
  /** A mask whose first row is: background, class 1, class 2, class 3. */
  const row = () => {
    const map = Labelmap.empty(grid);
    map.voxels.set([0, 1, 2, 3]);
    return map;
  };

  it("off, a write changes only empty voxels and those of the current class", () => {
    expect(writable({ value: 1, paintOver: false }, 0)).toBe(true);
    expect(writable({ value: 1, paintOver: false }, 1)).toBe(true);
    expect(writable({ value: 1, paintOver: false }, 2)).toBe(false);
    expect(writable({ value: 1, paintOver: true }, 2)).toBe(true);
    expect(writable(undefined, 2)).toBe(true);
    expect(ruleOf({ value: 4 })).toEqual({ value: 4, paintOver: false });
    const map = row();
    const edit = new LabelmapEdit(map, ruleOf({ value: 1, paintOver: false }));
    for (const n of [0, 1, 2, 3]) edit.set(n, 1);
    expect([...map.voxels.subarray(0, 4)]).toEqual([1, 1, 2, 3]);
    expect(edit.finish()?.indices).toEqual(new Uint32Array([0]));
  });

  it("on, a write replaces whatever is there", () => {
    const map = row();
    const edit = new LabelmapEdit(map, { value: 1, paintOver: true });
    for (const n of [0, 1, 2, 3]) edit.set(n, 1);
    expect([...map.voxels.subarray(0, 4)]).toEqual([1, 1, 1, 1]);
  });

  it("the eraser erases the current class only when off, everything when on", () => {
    const kept = row();
    const off = new LabelmapEdit(kept, { value: 2, paintOver: false });
    for (const n of [0, 1, 2, 3]) off.set(n, 0);
    expect([...kept.voxels.subarray(0, 4)]).toEqual([0, 1, 0, 3]);
    const cleared = row();
    const on = new LabelmapEdit(cleared, { value: 2, paintOver: true });
    for (const n of [0, 1, 2, 3]) on.set(n, 0);
    expect([...cleared.voxels.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  });

  it("region growing keeps to the edit's rule", () => {
    const map = Labelmap.empty(grid);
    map.voxels[index([4, 4, 0], [8, 8])] = 2;
    const box = { min: [0, 0, 0], max: [7, 7, 0] } as const;
    regionGrow(
      new LabelmapEdit(map, { value: 1, paintOver: false }),
      [0, 0, 0],
      1,
      () => true,
      box,
    );
    expect(map.counts()).toEqual(
      new Map([
        [1, 63],
        [2, 1],
      ]),
    );
    regionGrow(new LabelmapEdit(map, { value: 1, paintOver: true }), [0, 0, 0], 1, () => true, box);
    expect(map.counts()).toEqual(new Map([[1, 64]]));
  });

  it("slice interpolation replaces other classes only when told to", () => {
    const make = () => {
      const map = Labelmap.empty(geometry([9, 9, 9], [1, 1, 1]));
      const [I, J] = map.geometry.dimensions;
      for (const i of [0, 8]) {
        for (let j = 3; j <= 5; j++)
          for (let k = 3; k <= 5; k++) map.voxels[index([i, j, k], [I, J])] = 2;
      }
      map.voxels[index([4, 4, 4], [I, J])] = 1;
      return map;
    };
    const kept = make();
    interpolateSlices(kept, 2, 0);
    expect(kept.voxels[index([4, 4, 4], [9, 9])]).toBe(1);
    const over = make();
    interpolateSlices(over, 2, 0, true);
    expect(over.voxels[index([4, 4, 4], [9, 9])]).toBe(2);
  });

  it("frame interpolation replaces other classes only when told to", () => {
    const frame = geometry([64, 64, 1], [0.5, 0.5, 1]);
    const a = Labelmap.empty(frame);
    const b = Labelmap.empty(frame);
    disc(a, 0, 16, 16, 5, 1);
    disc(b, 0, 16, 16, 5, 1);
    const centre = index([32, 32, 0], [64, 64]);
    const kept = Labelmap.empty(frame);
    kept.voxels[centre] = 2;
    const over = Labelmap.empty(frame);
    over.voxels[centre] = 2;
    interpolateMasks(a, b, 1, [{ labelmap: kept, weight: 0.5 }]);
    interpolateMasks(a, b, 1, [{ labelmap: over, weight: 0.5 }], true);
    expect(kept.voxels[centre]).toBe(2);
    expect(over.voxels[centre]).toBe(1);
  });
});
