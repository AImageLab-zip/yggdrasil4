import type { ManifestModality } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { inSequenceOrder } from "./order.ts";

const mri = {
  id: "mri",
  plugin: "ygg.volume@1",
  name: "Brain MRI",
  formats: ["nifti"],
  deid: { profile: "strip-metadata" },
  sequences: [
    { id: "t1", name: "T1" },
    { id: "t1c", name: "T1c" },
    { id: "t2", name: "T2" },
    { id: "flair", name: "FLAIR" },
  ],
} as unknown as ManifestModality;
const entries = new Map([["mri", mri]]);
const series = (id: string, sequence?: string, modality = "mri") => ({
  id,
  modality,
  meta: { kind: "series" as const, ...(sequence && { sequence }) },
});

describe("inSequenceOrder", () => {
  it("follows the entry's sequences, not the upload order", () => {
    const uploaded = [
      series("a", "t2"),
      series("b", "t1"),
      series("c", "t1c"),
      series("d", "flair"),
    ];
    expect(inSequenceOrder(uploaded, entries).map(({ id }) => id)).toEqual(["b", "c", "a", "d"]);
  });

  it("keeps series of no listed sequence after them, in their own order", () => {
    const uploaded = [
      series("x"),
      series("a", "flair"),
      series("y", "dwi"),
      series("b", "t1"),
      series("z", undefined, "photo"),
    ];
    // The photograph keeps its place among them: only the entry's own series move.
    expect(inSequenceOrder(uploaded, entries).map(({ id }) => id)).toEqual([
      "b",
      "a",
      "x",
      "y",
      "z",
    ]);
    expect(
      inSequenceOrder([series("p", undefined, "photo"), ...uploaded.slice(1, 4)], entries).map(
        ({ id }) => id,
      ),
    ).toEqual(["p", "b", "a", "y"]);
  });
});
