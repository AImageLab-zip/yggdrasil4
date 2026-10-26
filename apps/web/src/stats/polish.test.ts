import { describe, expect, it } from "vitest";
import { missingFigures } from "./polish.tsx";

describe("a polished paragraph", () => {
  it("keeps every figure of the original", () => {
    const original = "120 patients from 3 sites; Cohen's kappa 0.82 (95% CI 0.75 to 0.88).";
    expect(
      missingFigures(
        original,
        "We annotated 120 patients at 3 sites; agreement was κ = 0.82 (95% CI 0.75 to 0.88).",
      ),
    ).toEqual([]);
    expect(
      missingFigures(original, "120 patients, 3 sites, kappa 0.8 (95% CI 0.75–0.88)."),
    ).toEqual(["0.82"]);
  });
});
