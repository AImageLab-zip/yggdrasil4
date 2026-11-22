import type { Selector } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import {
  againKey,
  type DatasetRows,
  REFERENCE,
  type ResearchInput,
  type StatsInput,
  type StatsOpinion,
  type StatsTask,
} from "./compute.ts";
import { humanAiStats } from "./humanAi.ts";

const dataset: DatasetRows = {
  patients: ["p1", "p2", "p3", "p4"].map((id) => ({ id, site: "mo" })),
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
};

let n = 0;
function opinion(
  task: string,
  target: string,
  reader: string,
  extra: Partial<StatsOpinion>,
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

const research = (part: Partial<ResearchInput>): ResearchInput => ({
  references: [],
  levels: [],
  confidence: [],
  arms: [],
  adoptions: [],
  ...part,
});

const input = (
  tasks: StatsTask[],
  opinions: StatsOpinion[],
  part: Partial<ResearchInput>,
): StatsInput => ({
  tasks,
  opinions,
  dataset,
  masks: [],
  maskExtents: [],
  pairs: [],
  research: research(part),
});

describe("human–AI figures", () => {
  it("are none without research data or without anything to show", () => {
    const opinions = [opinion("grade", "p1", "ann", { value: "low" })];
    expect(humanAiStats({ ...input([grade], opinions, {}), research: undefined }, {})).toEqual([]);
    expect(humanAiStats(input([grade], opinions, {}), {})).toEqual([]);
  });

  it("measure each reader against the known answers", () => {
    const answers = [
      ["p1", "low", "low", "low"],
      ["p2", "high", "high", "high"],
      ["p3", "high", "low", "high"],
    ] as const;
    const opinions = answers.flatMap(([target, a, b]) => [
      opinion("grade", target, "ann", { value: a }),
      opinion("grade", target, "bob", { value: b }),
    ]);
    const references = answers.map(([target, , , known]) =>
      opinion("grade", target, REFERENCE, { value: known, done: false }),
    );
    const [task] = humanAiStats(input([grade], opinions, { references }), {});
    expect(task?.knownTargets).toBe(3);
    const percent = (reader: string) =>
      task?.known.find((k) => k.reader === reader)?.figures.find((f) => f.measure === "percent")
        ?.value;
    expect(percent("ann")).toBe(1);
    expect(percent("bob")).toBeCloseTo(2 / 3);
    // The annotator filter keeps the reader's row.
    const [filtered] = humanAiStats(input([grade], opinions, { references }), { reader: "bob" });
    expect(filtered?.known.map((k) => k.reader)).toEqual(["bob"]);
  });

  it("measure each reader against their own first readings of repeated items", () => {
    const opinions = [
      opinion("grade", "p1", "ann", { value: "low" }),
      opinion("grade", "p2", "ann", { value: "high" }),
      opinion("grade", "p1", "bob", { value: "high" }),
      opinion("grade", "p2", "bob", { value: "high" }),
    ];
    const repeats = [
      opinion("grade", "p1", "ann", { value: "low" }),
      opinion("grade", "p2", "ann", { value: "high" }),
      opinion("grade", "p1", "bob", { value: "low" }),
      opinion("grade", "p2", "bob", { value: "high" }),
    ];
    const [task] = humanAiStats(input([grade], opinions, { repeats }), {});
    expect(task?.repeatTargets).toBe(2);
    const percent = (reader: string) =>
      task?.repeat.find((r) => r.reader === reader)?.figures.find((f) => f.measure === "percent")
        ?.value;
    expect(percent("ann")).toBe(1);
    expect(percent("bob")).toBe(0.5);
    // Second readings are no one else's: the readers' agreement leaves them out.
    expect(task?.known).toEqual([]);
  });

  it("measure shapes and masks read twice against the reader's first reading", () => {
    const box = (max: number): Selector => ({
      space: "pixel",
      geometry: { type: "Box", min: [0, 0], max: [max, 10] },
    });
    const shape: StatsTask = { ...grade, id: "box", kind: "shape", categories: ["t"] };
    const drawn = (reader: string, max: number) =>
      opinion("box", "p1", reader, { shape: { label: "t", selector: box(max) } });
    const [boxes] = humanAiStats(
      input([shape], [drawn("ann", 10), drawn("bob", 10)], { repeats: [drawn("ann", 5)] }),
      {},
    );
    // Dice of a 10×10 box and the 5×10 box inside it: 2·50 / 150.
    expect(boxes?.repeat.map((r) => r.reader)).toEqual(["ann"]);
    expect(boxes?.repeat[0]?.figures.find((f) => f.measure === "dice")?.value).toBeCloseTo(
      2 / 3,
      3,
    );

    const seg: StatsTask = { ...grade, id: "seg", level: "asset", kind: "mask", categories: ["l"] };
    const first = [opinion("seg", "v1", "ann", { labels: ["l"] })];
    const again = [opinion("seg", "v1", "ann", { labels: ["l"] })];
    const unread = humanAiStats(input([seg], first, { repeats: again }), {});
    expect(unread[0]?.repeat ?? []).toEqual([]);
    const overlap = (a: string, b: string, both: number) => ({
      task: "seg",
      target: "v1",
      a,
      b,
      label: "l",
      overlap: { a: 4, b: 4, both },
    });
    const [masks] = humanAiStats(
      {
        ...input([seg], first, { repeats: again }),
        masks: [overlap("ann", againKey("ann"), 3), overlap("ann", REFERENCE, 1)],
      },
      {},
    );
    expect(masks?.repeat[0]?.figures.find((f) => f.measure === "dice")?.value).toBe(0.75);
  });

  it("compare processors with the human readers' consensus", () => {
    const opinions = [
      opinion("grade", "p1", "ann", { value: "low" }),
      opinion("grade", "p1", "bob", { value: "low" }),
      opinion("grade", "p1", "processor:ai", { value: "low" }),
      opinion("grade", "p2", "ann", { value: "high" }),
      opinion("grade", "p2", "processor:ai", { value: "low" }),
    ];
    const [task] = humanAiStats(input([grade], opinions, {}), {});
    expect(task?.processors.map((p) => p.reader)).toEqual(["processor:ai"]);
    expect(task?.processors[0]?.figures.find((f) => f.measure === "percent")).toMatchObject({
      value: 0.5,
      items: 2,
    });
  });

  it("split the readings by whether AI help was offered", () => {
    const opinions = [
      opinion("grade", "p1", "ann", { value: "low" }),
      opinion("grade", "p1", "bob", { value: "low" }),
      opinion("grade", "p2", "ann", { value: "high" }),
      opinion("grade", "p2", "bob", { value: "high" }),
      opinion("grade", "p3", "ann", { value: "high" }),
      opinion("grade", "p3", "bob", { value: "low" }),
    ];
    const arms: ResearchInput["arms"] = [
      {
        task: "grade",
        targets: [
          { target: "p1", offered: true },
          { target: "p2", offered: true },
          { target: "p3", offered: false },
        ],
      },
    ];
    const [task] = humanAiStats(input([grade], opinions, { arms }), {});
    expect(
      task?.arms.map(({ offered, targets, readings }) => [offered, targets, readings]),
    ).toEqual([
      [true, 2, 4],
      [false, 1, 2],
    ]);
    expect(task?.arms[0]?.group.find((f) => f.measure === "fleiss")?.items).toBe(2);
  });

  it("give agreement by self-rated confidence", () => {
    const sure = opinion("grade", "p1", "ann", { value: "low" });
    const unsure = opinion("grade", "p2", "ann", { value: "high" });
    const opinions = [
      sure,
      unsure,
      opinion("grade", "p1", "bob", { value: "low" }),
      opinion("grade", "p1", "cat", { value: "low" }),
      opinion("grade", "p2", "bob", { value: "low" }),
      opinion("grade", "p2", "cat", { value: "low" }),
    ];
    const [task] = humanAiStats(
      input([grade], opinions, {
        levels: [{ task: "grade", levels: ["1", "2", "3"] }],
        confidence: [
          { task: "grade", reading: sure.id, reader: "ann", level: "3", rank: 2 },
          { task: "grade", reading: unsure.id, reader: "ann", level: "1", rank: 0 },
        ],
      }),
      {},
    );
    expect(task?.confidence.map((c) => [c.level, c.readings, c.consensus?.value])).toEqual([
      ["1", 1, 0],
      ["3", 1, 1],
    ]);
  });

  it("count the AI proposals members dismissed", () => {
    const opinions = [opinion("grade", "p1", "ann", { value: "low" })];
    const proposal = (target: string, readers: number) => ({
      task: "grade",
      target,
      processor: "processor:ai",
      readers,
    });
    expect(humanAiStats(input([grade], opinions, { dismissals: [proposal("p1", 0)] }), {})).toEqual(
      [],
    );
    const [task] = humanAiStats(
      input([grade], opinions, {
        dismissals: [proposal("p1", 2), proposal("p2", 0), proposal("p3", 1)],
      }),
      {},
    );
    expect(task?.dismissal).toEqual({ proposals: 3, dismissed: 2, readers: 3 });
  });

  it("count the AI proposals taken and how much they changed", () => {
    const box = (max: number): Selector => ({
      space: "pixel",
      geometry: { type: "Box", min: [0, 0], max: [max, 10] },
    });
    const shape: StatsTask = { ...grade, id: "box", kind: "shape", categories: ["t"] };
    const opinions = [
      opinion("box", "p1", "ann", { shape: { label: "t", selector: box(10) } }),
      opinion("box", "p1", REFERENCE, { shape: { label: "t", selector: box(10) } }),
    ];
    const adoptions: ResearchInput["adoptions"] = [
      { task: "box", target: "p1", reader: "ann", processor: "processor:ai", date: 0, dice: 1 },
      { task: "box", target: "p1", reader: "ann", processor: "processor:ai", date: 0, dice: 0.5 },
    ];
    const [task] = humanAiStats(
      input([shape], opinions.slice(0, 1), {
        adoptions,
        references: opinions.slice(1),
      }),
      {},
    );
    expect(task?.adoption).toEqual({ readings: 2, unchanged: 1, measured: 2, dice: 0.75 });
    expect(task?.known[0]?.figures.find((f) => f.measure === "dice")?.value).toBeCloseTo(1, 2);
  });

  it("measure masks against their proposals and the known answers once read", () => {
    const seg: StatsTask = { ...grade, id: "seg", level: "asset", kind: "mask", categories: ["l"] };
    const opinions = [
      opinion("seg", "v1", "ann", { labels: ["l"], frame: 2 }),
      opinion("seg", "v1", "processor:ai", { labels: ["l"], frame: 2 }),
    ];
    const references = [opinion("seg", "v1", REFERENCE, { labels: ["l"], frame: 2 })];
    const adoptions: ResearchInput["adoptions"] = [
      { task: "seg", target: "v1", frame: 2, reader: "ann", processor: "processor:ai", date: 0 },
    ];
    const unread = humanAiStats(input([seg], opinions, { adoptions, references }), {});
    expect(unread[0]?.adoption).toEqual({ readings: 1, unchanged: 0, measured: 0, dice: null });
    expect(unread[0]?.known).toEqual([]);
    const overlap = (a: string, b: string, both: number, frame = 2) => ({
      task: "seg",
      target: "v1",
      frame,
      a,
      b,
      label: "l",
      overlap: { a: 4, b: 4, both },
    });
    const masks = [
      // The reader's mask against the proposal: Dice 0.5.
      overlap("processor:ai", "ann", 2),
      // Another frame's masks are another reading.
      overlap("processor:ai", "ann", 4, 5),
      overlap("ann", REFERENCE, 3),
      overlap("processor:ai", REFERENCE, 4),
    ];
    const [task] = humanAiStats(
      { ...input([seg], opinions, { adoptions, references }), masks },
      {},
    );
    expect(task?.adoption).toEqual({ readings: 1, unchanged: 0, measured: 1, dice: 0.5 });
    expect(
      task?.known.map(({ reader, figures }) => [
        reader,
        figures.find((f) => f.measure === "dice")?.value,
      ]),
    ).toEqual([
      ["ann", 0.75],
      ["processor:ai", 1],
    ]);
  });
});
