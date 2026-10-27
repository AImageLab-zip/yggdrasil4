import { describe, expect, it } from "vitest";
import {
  CORRECTION,
  type DatasetRows,
  type MaskOverlap,
  type StatsInput,
  type StatsOpinion,
  type StatsTask,
} from "./compute.ts";
import { correctionStats } from "./corrections.ts";

const dataset: DatasetRows = {
  patients: ["p1", "p2", "p3"].map((id) => ({ id, site: "mo" })),
  studies: [],
  series: [],
};

const grade: StatsTask = {
  id: "grade",
  level: "patient",
  readers: 2,
  kind: "nominal",
  categories: ["low", "high"],
  rule: "majority-vote",
  correction: true,
};
const seg: StatsTask = {
  id: "seg",
  level: "patient",
  readers: 1,
  kind: "mask",
  categories: ["liver"],
  rule: "staple",
  correction: true,
};

let n = 0;
function opinion(
  task: string,
  target: string,
  reader: string,
  extra: Partial<StatsOpinion> = {},
): StatsOpinion {
  n += 1;
  return {
    id: `a${n}`,
    task,
    target,
    reader,
    consensus: false,
    done: true,
    site: "mo",
    series: null,
    date: Date.UTC(2026, 9, 1),
    ...extra,
  };
}

const input = (
  tasks: StatsTask[],
  opinions: StatsOpinion[],
  corrections: StatsOpinion[],
  masks: MaskOverlap[] = [],
): StatsInput => ({
  tasks,
  opinions,
  dataset,
  masks,
  maskExtents: [],
  pairs: [],
  corrections,
});

describe("readers against corrections", () => {
  it("are none without corrections, or for a task without a correction stage", () => {
    const opinions = [opinion("grade", "p1", "ann", { value: "low" })];
    expect(correctionStats(input([grade], opinions, []), {})).toEqual([]);
    const corrections = [opinion("grade", "p1", CORRECTION, { value: "low", done: false })];
    expect(
      correctionStats(input([{ ...grade, correction: false }], opinions, corrections), {}),
    ).toEqual([]);
  });

  it("count the readings a correction changed and measure each reader against them", () => {
    const opinions = [
      opinion("grade", "p1", "ann", { value: "low" }),
      opinion("grade", "p1", "bob", { value: "high" }),
      opinion("grade", "p2", "ann", { value: "high" }),
      opinion("grade", "p2", "bob", { value: "high" }),
      // Not corrected: left out.
      opinion("grade", "p3", "ann", { value: "low" }),
      // A processor's proposal is no reading.
      opinion("grade", "p1", "processor:ai", { value: "low", done: false }),
    ];
    const corrections = [
      opinion("grade", "p1", CORRECTION, { value: "low", done: false }),
      opinion("grade", "p2", CORRECTION, { value: "high", done: false }),
    ];
    const [found] = correctionStats(input([grade], opinions, corrections), {});
    expect(found).toMatchObject({
      task: "grade",
      targets: 2,
      readings: 4,
      changed: 1,
      measured: 4,
    });
    expect(found?.readers.map((r) => [r.reader, r.figures[0]?.items])).toEqual([
      ["ann", 2],
      ["bob", 2],
    ]);
    expect(found?.pooled[0]?.items).toBe(4);
    // One reader alone.
    const [ann] = correctionStats(input([grade], opinions, corrections), { reader: "ann" });
    expect(ann).toMatchObject({ readings: 2, changed: 0, measured: 2 });
    expect(ann?.readers.map((r) => r.reader)).toEqual(["ann"]);
  });

  it("give masks their Dice with the correction once compared", () => {
    const opinions = [opinion("seg", "p1", "ann", { labels: ["liver"] })];
    const corrections = [opinion("seg", "p1", CORRECTION, { labels: ["liver"], done: false })];
    const unread = correctionStats(input([seg], opinions, corrections), {});
    expect(unread).toMatchObject([{ task: "seg", readings: 1, changed: null, readers: [] }]);
    const masks: MaskOverlap[] = [
      {
        task: "seg",
        target: "p1",
        a: "ann",
        b: CORRECTION,
        label: "liver",
        overlap: { a: 10, b: 10, both: 5 },
      },
    ];
    const [read] = correctionStats(input([seg], opinions, corrections, masks), {});
    const dice = read?.readers[0]?.figures.find((f) => f.measure === "dice");
    expect(read?.readers[0]?.reader).toBe("ann");
    expect(dice?.value).toBeCloseTo(0.5);
  });
});
