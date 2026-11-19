import { describe, expect, it } from "vitest";
import { lineDiff } from "./lineDiff.ts";

describe("lineDiff", () => {
  it("finds nothing in equal texts", () => {
    expect(lineDiff("a\nb\nc", "a\nb\nc")).toEqual({ added: [false, false, false], removed: 0 });
  });

  it("marks inserted and changed lines, and counts removed ones", () => {
    const { added, removed } = lineDiff("a\nb\nc\nd", "a\nB\nc\nx\nd");
    expect(added).toEqual([false, true, false, true, false]);
    expect(removed).toBe(1);
  });

  it("counts lines that are only removed", () => {
    expect(lineDiff("a\nb\nc", "a\nc")).toEqual({ added: [false, false], removed: 1 });
  });

  it("marks everything new against an empty text", () => {
    expect(lineDiff("", "a\nb").added).toEqual([true, true]);
  });
});
