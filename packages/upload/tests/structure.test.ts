import type { Structure } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { completionFlags, missingSeries, REQUIRED_SERIES_FLAG } from "../src/structure.ts";

const structure: Structure = {
  timepoints: [
    { id: "baseline", name: "Baseline" },
    { id: "post-op", name: "Post-op" },
  ],
  requiredSeries: [
    { modality: "mri", sequence: "t1" },
    { modality: "mri", sequence: "flair" },
    { modality: "ct", timepoints: ["post-op"] },
  ],
};

const mri = (sequence: string) => ({ modality: "mri", sequence });

describe("required series", () => {
  it("lists what a study lacks at its timepoint", () => {
    expect(missingSeries(structure, { timepoint: "baseline", series: [mri("t1")] })).toEqual([
      { modality: "mri", sequence: "flair" },
    ]);
    const full = [mri("t1"), mri("flair")];
    expect(missingSeries(structure, { timepoint: "baseline", series: full })).toEqual([]);
    expect(missingSeries(structure, { timepoint: "post-op", series: full })).toEqual([
      { modality: "ct", timepoints: ["post-op"] },
    ]);
    // Without a timepoint, only the rules for every study apply.
    expect(missingSeries(structure, { series: full })).toEqual([]);
    expect(missingSeries(undefined, { series: [] })).toEqual([]);
  });

  it("sets the completion flag only when every study is complete", () => {
    const complete = { timepoint: "baseline", series: [mri("t1"), mri("flair")] };
    const partial = { timepoint: "baseline", series: [mri("t1")] };
    expect(completionFlags(structure, { other: true }, [complete])).toEqual({
      other: true,
      [REQUIRED_SERIES_FLAG]: true,
    });
    expect(
      completionFlags(structure, { [REQUIRED_SERIES_FLAG]: true }, [complete, partial]),
    ).toEqual({});
    expect(completionFlags(structure, {}, [])).toEqual({});
    expect(completionFlags({ timepoints: structure.timepoints }, {}, [partial])).toBeUndefined();
  });
});
