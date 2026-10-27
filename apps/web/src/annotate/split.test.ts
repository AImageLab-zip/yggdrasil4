import { describe, expect, it } from "vitest";
import { type PoolMember, splitPreview } from "./split.ts";

const pool = (count: number, siteId: string | null = null): PoolMember[] =>
  Array.from({ length: count }, (_, i) => ({ userId: `${siteId ?? "any"}-${i}`, siteId }));

describe("splitPreview", () => {
  it("gives everyone every item and every statistic, two-way", () => {
    const preview = splitPreview({ design: "everyone" }, 1, pool(3));
    expect([...preview.shares.values()]).toEqual([1, 1, 1]);
    expect(preview.multiRead).toBe(1);
    expect(preview.statistics).toEqual([
      "cohen",
      "fleiss",
      "krippendorff",
      "icc-two-way",
      "pairwise",
    ]);
  });

  it("shares balanced items by readers over annotators", () => {
    const preview = splitPreview({ design: "balanced" }, 2, pool(4));
    expect([...preview.shares.values()]).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(preview.statistics).toContain("icc-one-way");
    // One reader per item: nothing to compare.
    expect(splitPreview({ design: "balanced" }, 1, pool(4)).statistics).toEqual([]);
  });

  it("double-reads the overlap share", () => {
    const preview = splitPreview({ design: "overlap", overlap: 20 }, 1, pool(4));
    expect(preview.shares.get("any-0")).toBeCloseTo(0.3);
    expect(preview.multiRead).toBeCloseTo(0.2);
    expect(preview.statistics).toContain("krippendorff");
    expect(splitPreview({ design: "overlap", overlap: 20 }, 1, pool(1)).statistics).toEqual([]);
  });

  it("splits per site among that site's annotators", () => {
    const preview = splitPreview({ design: "site" }, 1, [...pool(2, "a"), ...pool(1, "b")]);
    expect(preview.shares.get("a-0")).toBe(0.5);
    expect(preview.shares.get("b-0")).toBe(1);
    expect(preview.statistics).toEqual([]);
  });

  it("shares assigned correctors among each item's non-readers", () => {
    const preview = splitPreview({ design: "balanced", correctors: 1 }, 2, pool(4));
    expect([...preview.correctorShares.values()]).toEqual([0.25, 0.25, 0.25, 0.25]);
    // Not enough non-readers: as many as there are.
    const few = splitPreview({ design: "balanced", correctors: 3 }, 2, pool(3));
    expect(few.correctorShares.get("any-0")).toBeCloseTo(1 / 3);
    expect(splitPreview({ design: "balanced" }, 2, pool(4)).correctorShares.size).toBe(0);
  });
});
