import { describe, expect, it } from "vitest";
import {
  isConsensusRule,
  majorityMask,
  majoritySubset,
  majorityVote,
  mean,
  median,
  staple,
  stapleMask,
} from "../src/index.ts";

describe("majority vote", () => {
  it("takes the value most readers gave", () => {
    expect(majorityVote(["a", "b", "a"])).toBe("a");
    expect(majorityVote([true, false, false, true, true])).toBe(true);
    expect(majorityVote([{ x: 1 }, { x: 1 }, { x: 2 }])).toEqual({ x: 1 });
  });

  it("gives no answer for a tie or no readers", () => {
    expect(majorityVote(["a", "b"])).toBeUndefined();
    expect(majorityVote(["a", "a", "b", "b", "c"])).toBeUndefined();
    expect(majorityVote([])).toBeUndefined();
  });

  it("keeps options more than half of the readers chose", () => {
    expect(majoritySubset([["a", "b"], ["a"], ["b", "c", "a"]])).toEqual(["a", "b"]);
    expect(majoritySubset([["a"], ["b"]])).toEqual([]);
    // Repeating an option within one answer counts once.
    expect(majoritySubset([["a", "a"], ["b"], ["c"]])).toEqual([]);
  });
});

describe("median and mean", () => {
  it("compute the middle and the average", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(mean([1, 2, 6])).toBe(3);
    expect(median([])).toBeUndefined();
    expect(mean([])).toBeUndefined();
  });
});

describe("masks", () => {
  it("votes per voxel, ties to background", () => {
    const masks = [
      [0, 1, 1, 2, 2],
      [0, 1, 2, 2, 0],
      [1, 0, 2, 2, 1],
    ];
    expect(Array.from(majorityMask(masks))).toEqual([0, 1, 2, 2, 0]);
    expect(Array.from(majorityMask([[1], [2]]))).toEqual([0]);
    expect(() => majorityMask([[1], [1, 2]])).toThrow(RangeError);
    expect(() => majorityMask([])).toThrow(RangeError);
  });

  it("STAPLE agrees with unanimous raters", () => {
    const rater = [1, 1, 0, 0, 1, 0, 0, 0];
    const result = staple([rater, rater, rater]);
    expect(Array.from(result.probability, (p) => (p > 0.5 ? 1 : 0))).toEqual(rater);
    for (const sensitivity of result.sensitivity) expect(sensitivity).toBeCloseTo(1, 5);
    for (const specificity of result.specificity) expect(specificity).toBeCloseTo(1, 5);
  });

  it("STAPLE weighs a rater who disagrees with the others less", () => {
    const truth = Array.from({ length: 400 }, (_, i) => (i % 4 === 0 ? 1 : 0));
    const good = [...truth];
    const alsoGood = truth.map((v, i) => (i === 8 ? 0 : v));
    // A rater who marks a lot of background as well.
    const sloppy = truth.map((v, i) => (i % 4 === 1 ? 1 : v));
    const result = staple([good, alsoGood, sloppy]);
    const decided = Array.from(result.probability, (p) => (p >= 0.5 ? 1 : 0));
    expect(decided).toEqual(truth);
    expect(result.specificity[2]).toBeLessThan(result.specificity[0] as number);
    expect(result.sensitivity[0]).toBeGreaterThan(0.99);
    expect(result.iterations).toBeGreaterThan(0);
  });

  it("STAPLE of label masks keeps each voxel's most probable label", () => {
    const a = [0, 1, 1, 2, 2, 0];
    const b = [0, 1, 1, 2, 2, 0];
    const c = [0, 1, 2, 2, 0, 1];
    expect(Array.from(stapleMask([a, b, c]))).toEqual([0, 1, 1, 2, 2, 0]);
    // Only the labels asked for.
    expect(Array.from(stapleMask([a, b, c], [2]))).toEqual([0, 0, 0, 2, 2, 0]);
  });

  it("names the rules", () => {
    expect(isConsensusRule("staple")).toBe(true);
    expect(isConsensusRule("none")).toBe(false);
    expect(isConsensusRule(undefined)).toBe(false);
  });
});
