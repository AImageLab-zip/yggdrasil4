import { describe, expect, it } from "vitest";
import {
  cohenKappa,
  dice,
  fleissKappa,
  icc,
  iccOneWay,
  iou,
  krippendorffAlpha,
  meanOf,
} from "./metrics.ts";

/** Expands per-category counts into one rating per reader. */
function ratingsOf(counts: readonly number[]): string[] {
  return counts.flatMap((count, category) => Array<string>(count).fill(`c${category + 1}`));
}

describe("Cohen's kappa", () => {
  it("matches the textbook 2 × 2 example (κ = 0.4)", () => {
    // 50 items: both yes 20, A yes B no 5, A no B yes 10, both no 15.
    const a = [...Array(25).fill("yes"), ...Array(25).fill("no")];
    const b = [
      ...Array(20).fill("yes"),
      ...Array(5).fill("no"),
      ...Array(10).fill("yes"),
      ...Array(15).fill("no"),
    ];
    expect(cohenKappa(a, b)).toBeCloseTo(0.4, 10);
  });

  it("matches the three-category value worked by hand (κ = 0.48 / 0.68)", () => {
    // p_o = 4/5, p_e = (2·1 + 2·2 + 1·2)/25 = 0.32: κ = 0.7058823529411764, as
    // sklearn.metrics.cohen_kappa_score computes it.
    const a = ["negative", "positive", "negative", "neutral", "positive"];
    const b = ["negative", "positive", "neutral", "neutral", "positive"];
    expect(cohenKappa(a, b)).toBeCloseTo(0.7058823529411764, 12);
  });

  it("is undefined without variation or items", () => {
    expect(cohenKappa(["a", "a"], ["a", "a"])).toBeNull();
    expect(cohenKappa(["a"], ["b"])).toBeNull();
    expect(cohenKappa([1, 2], [2, 1])).toBeCloseTo(-1, 12);
  });
});

describe("Fleiss' kappa", () => {
  it("matches Fleiss (1971) as worked on Wikipedia (κ = 0.210)", () => {
    const table = [
      [0, 0, 0, 0, 14],
      [0, 2, 6, 4, 2],
      [0, 0, 3, 5, 6],
      [0, 3, 9, 2, 0],
      [2, 2, 8, 1, 1],
      [7, 7, 0, 0, 0],
      [3, 2, 6, 3, 0],
      [2, 5, 3, 2, 2],
      [6, 5, 2, 1, 0],
      [0, 2, 2, 3, 7],
    ];
    // statsmodels.stats.inter_rater.fleiss_kappa: 0.20993070442195522.
    expect(fleissKappa(table.map(ratingsOf))).toBeCloseTo(0.20993070442195522, 12);
  });

  it("pools two readers' categories and skips items rated once", () => {
    // P̄ = (1 + 1 + 0) / 3, chance 0.5² + 0.5²: κ = (2/3 − 1/2) / (1/2).
    expect(fleissKappa([["a", "a"], ["b", "b"], ["a", "b"], ["c"]])).toBeCloseTo(1 / 3, 12);
    expect(fleissKappa([["a", "a"]])).toBeNull();
    expect(
      fleissKappa([
        ["a", "a"],
        ["a", "a"],
      ]),
    ).toBeNull();
  });
});

describe("Krippendorff's alpha", () => {
  // Krippendorff (2011), "Computing Krippendorff's alpha-reliability": 4 observers, 12 units,
  // missing values. Published: nominal 0.743, ordinal 0.815, interval 0.849 (also the reference
  // values of the `krippendorff` Python package's tests).
  const observers: (number | null)[][] = [
    [1, 2, 3, 3, 2, 1, 4, 1, 2, null, null, null],
    [1, 2, 3, 3, 2, 2, 4, 1, 2, 5, null, 3],
    [null, 3, 3, 3, 2, 3, 4, 2, 2, 5, 1, null],
    [1, 2, 3, 3, 2, 4, 4, 1, 2, 5, 1, null],
  ];
  const units = Array.from({ length: 12 }, (_, u) =>
    observers.flatMap((row) => (row[u] === null ? [] : [row[u] as number])),
  );

  it("matches the nominal value", () => {
    expect(krippendorffAlpha(units, "nominal")).toBeCloseTo(0.743, 3);
  });

  it("matches the ordinal value", () => {
    const named = units.map((values) => values.map(String));
    expect(krippendorffAlpha(named, "ordinal", ["1", "2", "3", "4", "5"])).toBeCloseTo(0.815, 3);
  });

  it("matches the interval value", () => {
    expect(krippendorffAlpha(units, "interval")).toBeCloseTo(0.849, 3);
  });

  it("is undefined without pairable values or disagreement to expect", () => {
    expect(krippendorffAlpha([[1], [2]], "nominal")).toBeNull();
    expect(
      krippendorffAlpha(
        [
          [1, 1],
          [1, 1],
        ],
        "interval",
      ),
    ).toBeNull();
    expect(
      krippendorffAlpha(
        [
          ["a", "a"],
          ["a", "a"],
        ],
        "nominal",
      ),
    ).toBeNull();
  });
});

describe("ICC", () => {
  // Shrout and Fleiss (1979), table 2: 6 targets, 4 judges. Its mean squares (BMS 11.24, JMS
  // 32.49, EMS 1.02, WMS 6.26) give ICC(1,1) 0.165742, ICC(2,1) 0.289764 and ICC(3,1) 0.714841,
  // which the paper rounds to 0.17, 0.29 and 0.71.
  const table = [
    [9, 2, 5, 8],
    [6, 1, 3, 2],
    [8, 4, 6, 8],
    [7, 1, 2, 6],
    [10, 5, 6, 9],
    [6, 2, 4, 7],
  ];

  it("matches Shrout and Fleiss's ICC(1,1), ICC(2,1) and ICC(3,1)", () => {
    const result = icc(table);
    expect(result?.icc1).toBeCloseTo(0.165742, 5);
    expect(result?.icc2).toBeCloseTo(0.289764, 5);
    expect(result?.icc3).toBeCloseTo(0.714841, 5);
  });

  it("gives the same one-way ICC on a complete table, and handles differing counts", () => {
    expect(iccOneWay(table)).toBeCloseTo(0.165742, 5);
    // Unbalanced (Shrout and Fleiss's one-way model with k0 = (N − Σn²/N)/(a − 1)), by hand.
    const groups = [
      [1, 3],
      [4, 6],
      [7, 9, 9.5],
    ];
    const grand = 39.5 / 7;
    const msb = (2 * (2 - grand) ** 2 + 2 * (5 - grand) ** 2 + 3 * (25.5 / 3 - grand) ** 2) / 2;
    const msw = (2 + 2 + ((7 - 8.5) ** 2 + (9 - 8.5) ** 2 + (9.5 - 8.5) ** 2)) / (7 - 3);
    const k0 = (7 - 17 / 7) / 2;
    expect(iccOneWay(groups)).toBeCloseTo((msb - msw) / (msb + (k0 - 1) * msw), 12);
  });

  it("is undefined for too few items", () => {
    expect(icc([[1, 2]])).toBeNull();
    expect(iccOneWay([[1, 2], [3]])).toBeNull();
  });
});

describe("Dice and IoU", () => {
  it("compares overlaps", () => {
    expect(dice({ a: 10, b: 10, both: 5 })).toBe(0.5);
    expect(iou({ a: 10, b: 10, both: 5 })).toBeCloseTo(1 / 3, 12);
    expect(dice({ a: 4, b: 0, both: 0 })).toBe(0);
    expect(dice({ a: 0, b: 0, both: 0 })).toBeNull();
    expect(iou({ a: 0, b: 0, both: 0 })).toBeNull();
  });

  it("averages the defined values", () => {
    expect(meanOf([1, null, 0])).toBe(0.5);
    expect(meanOf([null])).toBeNull();
  });
});
