import { describe, expect, it } from "vitest";
import { dicomPseudonym } from "../src/index.ts";

describe("dicomPseudonym", () => {
  it("takes up to 64 characters without DICOM delimiters or controls", () => {
    for (const ok of ["P-001", "x", "a".repeat(64), "Ñandú 7", "Patient 12 (A)", "患者-3"]) {
      expect(dicomPseudonym(ok), ok).toBe(true);
    }
  });

  it("refuses what cannot be a Patient's Name and Patient ID", () => {
    for (const bad of [
      "",
      "a".repeat(65),
      "A\\B",
      "Doe^Jane",
      "A=B",
      "tab\there",
      "line\nbreak",
      " leading",
      "trailing ",
    ]) {
      expect(dicomPseudonym(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("counts characters, not UTF-16 code units", () => {
    expect(dicomPseudonym("😀".repeat(64))).toBe(true);
    expect(dicomPseudonym("😀".repeat(65))).toBe(false);
  });
});
