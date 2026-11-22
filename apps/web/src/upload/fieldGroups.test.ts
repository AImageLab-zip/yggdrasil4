import { describe, expect, test } from "vitest";
import { fieldGroup, groupCounts } from "./ReviewView.tsx";

describe("the review's plain field groups (SETUP-30)", () => {
  test("names, dates, places, image identifiers and private tags", () => {
    expect(fieldGroup("PatientName")).toBe("names");
    expect(fieldGroup("PatientID")).toBe("names");
    expect(fieldGroup("AccessionNumber")).toBe("names");
    expect(fieldGroup("StudyDate")).toBe("dates");
    expect(fieldGroup("tIME")).toBe("dates");
    expect(fieldGroup("InstitutionName")).toBe("places");
    expect(fieldGroup("StationName")).toBe("places");
    expect(fieldGroup("SOPInstanceUID")).toBe("uids");
    expect(fieldGroup("00131010")).toBe("private");
    expect(fieldGroup("00100010")).toBe("other");
    expect(fieldGroup("descrip")).toBe("other");
  });

  test("counts each field once, in the groups' order", () => {
    expect(
      groupCounts(["SOPInstanceUID", "PatientName", "PatientID", "PatientName", "00131010"]),
    ).toEqual([
      ["names", 2],
      ["uids", 1],
      ["private", 1],
    ]);
  });
});
