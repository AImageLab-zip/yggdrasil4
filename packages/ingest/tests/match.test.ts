import type { ManifestModality } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { candidateEntries, matchEntry, matchSequence } from "../src/match.ts";

const sequences = [
  { id: "t1", name: "T1" },
  { id: "t1c", name: "T1c" },
  { id: "t2", name: "T2" },
  { id: "flair", name: "FLAIR" },
];

describe("matchSequence", () => {
  it.each([
    ["AX T1", "t1"],
    ["AX T1C POST", "t1c"],
    ["BraTS_001_t1ce.nii.gz", "t1c"],
    ["sag t2w", "t2"],
    ["T2 FLAIR", "flair"],
    ["DWI b1000", undefined],
  ])("%s → %s", (label, expected) => {
    expect(matchSequence(label, sequences)).toBe(expected);
  });

  it("matches names and skips encrypted ones", () => {
    const named = [
      { id: "a", name: "Pre-contrast" },
      { id: "b", name: { enc: "x", epoch: 1 } as never },
    ];
    expect(matchSequence("precontrast axial", named)).toBe("a");
    expect(matchSequence("b", named)).toBe("b");
    expect(matchSequence("anything", undefined)).toBeUndefined();
  });
});

describe("entries", () => {
  const entries: ManifestModality[] = [
    { id: "ct", plugin: "ygg.volume@1", name: "CT", formats: ["dicom"] },
    { id: "brain", plugin: "ygg.volume@1", name: "Brain MRI", formats: ["dicom", "nifti"] },
    { id: "photo", plugin: "ygg.image2d@1", deid: { profile: "strip-metadata" } },
  ];

  it("lists the entries whose formats and profile fit", () => {
    expect(candidateEntries(entries, "dicom").map(({ id }) => id)).toEqual(["ct", "brain"]);
    expect(candidateEntries(entries, "nifti").map(({ id }) => id)).toEqual(["brain", "photo"]);
    expect(candidateEntries(entries, "png").map(({ id }) => id)).toEqual(["photo"]);
  });

  it("guesses the entry from the DICOM Modality, else takes the first", () => {
    const dicom = candidateEntries(entries, "dicom");
    expect(matchEntry(dicom, "MR")?.id).toBe("brain");
    expect(matchEntry(dicom, "CT")?.id).toBe("ct");
    expect(matchEntry(dicom, "PT")?.id).toBe("ct");
    expect(matchEntry([], "CT")).toBeUndefined();
  });
});
