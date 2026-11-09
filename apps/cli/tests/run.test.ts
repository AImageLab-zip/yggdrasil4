import { describe, expect, it } from "vitest";
import { seriesName } from "../src/run.ts";

describe("seriesName", () => {
  it("drops the extension, .nii.gz counting as one", () => {
    expect(seriesName("P001_0000.nii.gz")).toBe("P001_0000");
    expect(seriesName("IOP_Center_1.png")).toBe("IOP_Center_1");
    expect(seriesName("upper.jaw.stl")).toBe("upper.jaw");
    expect(seriesName("slice_03_HR_crop.tif")).toBe("slice_03_HR_crop");
  });

  it("keeps a name without an extension, and never an empty description", () => {
    expect(seriesName("README")).toBe("README");
    expect(seriesName(".hidden")).toBe(".hidden");
    expect(seriesName("  ")).toBeUndefined();
  });
});
