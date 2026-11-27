import { describe, expect, it } from "vitest";
import { namedAfterFile, seriesName } from "../src/naming.ts";

describe("series names from file names", () => {
  it("drops the extension, `.nii.gz` counting as one", () => {
    expect(seriesName("ios_lower_DF0001.stl")).toBe("ios_lower_DF0001");
    expect(seriesName("P001_0000.nii.gz")).toBe("P001_0000");
    expect(seriesName(".stl")).toBe(".stl");
  });

  it("names a series only when asked and when it has no description of its own", () => {
    const plain = { meta: { kind: "series" } as { kind: string; description?: string } };
    expect(namedAfterFile(plain, "ios_upper.stl", true).meta.description).toBe("ios_upper");
    expect(namedAfterFile(plain, "ios_upper.stl", false)).toBe(plain);
    const dicom = { meta: { kind: "series", description: "AX T1" } };
    expect(namedAfterFile(dicom, "x.dcm", true)).toBe(dicom);
  });
});
