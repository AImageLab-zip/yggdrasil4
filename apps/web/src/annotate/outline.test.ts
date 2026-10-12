import { describe, expect, test } from "vitest";
import { maskOutline } from "./outline.ts";

function maskOf(rows: string[]): [Uint8Array, number, number] {
  const width = rows[0]?.length ?? 0;
  const mask = new Uint8Array(width * rows.length);
  rows.forEach((row, y) => {
    for (let x = 0; x < width; x++) if (row[x] === "#") mask[x + width * y] = 1;
  });
  return [mask, width, rows.length];
}

function area(points: readonly [number, number][]): number {
  let sum = 0;
  points.forEach(([x0, y0], n) => {
    const [x1, y1] = points[(n + 1) % points.length] ?? [0, 0];
    sum += x0 * y1 - x1 * y0;
  });
  return Math.abs(sum / 2);
}

describe("maskOutline", () => {
  test("a rectangle's outline runs along its pixels' edges", () => {
    const outline = maskOutline(...maskOf(["....", ".##.", ".##.", "...."]));
    expect(outline).not.toBeNull();
    expect(new Set(outline?.map((p) => p.join(",")))).toEqual(
      new Set(["0.5,0.5", "2.5,0.5", "2.5,2.5", "0.5,2.5"]),
    );
  });

  test("one pixel", () => {
    const outline = maskOutline(...maskOf(["#"])) ?? [];
    expect(outline).toHaveLength(4);
    expect(area(outline)).toBe(1);
  });

  test("the largest region, its outer boundary only", () => {
    const outline =
      maskOutline(
        ...maskOf(["#.......", "........", "..#####.", "..#...#.", "..#####.", "........"]),
      ) ?? [];
    // The ring's outer boundary: 5 × 3 pixels, its hole left out.
    expect(area(outline)).toBe(15);
  });

  test("an L shape keeps its corners", () => {
    const outline = maskOutline(...maskOf(["#..", "#..", "###"])) ?? [];
    expect(outline).toHaveLength(6);
    expect(area(outline)).toBe(5);
  });

  test("an empty mask has no outline", () => {
    expect(maskOutline(...maskOf(["...", "..."]))).toBeNull();
  });
});
