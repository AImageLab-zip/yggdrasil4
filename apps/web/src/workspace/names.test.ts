import type { ManifestModality } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { modalityName, seriesName, shortSeriesName, studyName } from "./names.ts";

const entries = new Map<string, ManifestModality>([
  [
    "brain",
    {
      id: "brain",
      plugin: "ygg.volume@1",
      name: "Brain MRI",
      sequences: [{ id: "t1c", name: "T1c" }],
    },
  ],
]);

describe("workspace names", () => {
  it("names a series by description, then sequence, then modality name", () => {
    expect(
      seriesName(entries, { modality: "brain", meta: { kind: "series", description: "Axial" } }),
    ).toBe("Axial");
    expect(
      seriesName(entries, { modality: "brain", meta: { kind: "series", sequence: "t1c" } }),
    ).toBe("T1c");
    expect(seriesName(entries, { modality: "brain", meta: { kind: "series" } })).toBe("Brain MRI");
    expect(seriesName(entries, { modality: "ct", meta: { kind: "series" } })).toBe("ct");
    expect(modalityName(entries, "brain")).toBe("Brain MRI");
  });

  it("gives a study without label or timepoint no name of its own", () => {
    expect(studyName({ meta: { kind: "study", date: "2024-01-01" } })).toBeUndefined();
    expect(studyName({ meta: { kind: "study", label: "baseline" } })).toBe("baseline");
  });

  it("shortens a file name to what its folder does not say already", () => {
    const dental = new Map<string, ManifestModality>([
      ["ios", { id: "ios", plugin: "ygg.mesh@1", name: "Intraoral scan" }],
      [
        "intraoral-photo",
        { id: "intraoral-photo", plugin: "ygg.image2d@1", name: "Intraoral photographs" },
      ],
      ["panoramic", { id: "panoramic", plugin: "ygg.image2d@1", name: "Panoramic" }],
    ]);
    const named = (modality: string, description: string) =>
      shortSeriesName(dental, { modality, meta: { kind: "series", description } }, "DF0001");
    expect(named("ios", "ios_upper_DF0001")).toBe("Upper");
    expect(named("intraoral-photo", "intraoral_3_DF0001")).toBe("3");
    expect(named("panoramic", "panoramic_DF0001")).toBeUndefined();
    expect(shortSeriesName(dental, { modality: "ios", meta: { kind: "series" } }, "DF0001")).toBe(
      undefined,
    );
  });
});
