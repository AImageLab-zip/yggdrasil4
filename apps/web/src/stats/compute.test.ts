import { mean } from "@yggdrasil/plugin-api";
import type { Selector } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import {
  bootstrapInterval,
  computeStats,
  type DatasetRows,
  type StatsInput,
  type StatsOpinion,
  type StatsTask,
} from "./compute.ts";
import { cohenKappa } from "./metrics.ts";
import { planesOf, shapeOverlap } from "./shapes.ts";

const dataset: DatasetRows = {
  patients: [
    { id: "p1", site: "mo" },
    { id: "p2", site: "mo" },
    { id: "p3", site: "bo" },
  ],
  studies: [
    { id: "s1", patient: "p1", site: "mo", timepoint: "baseline" },
    { id: "s2", patient: "p2", site: "mo", timepoint: "follow-up" },
    { id: "s3", patient: "p3", site: "bo" },
  ],
  series: [
    { id: "x1", study: "s1", patient: "p1", site: "mo", modality: "ct", images: 100 },
    { id: "x2", study: "s2", patient: "p2", site: "mo", modality: "mr", images: 20 },
    { id: "x3", study: "s3", patient: "p3", site: "bo", modality: "ct", images: 50 },
  ],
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
function opinion(task: string, target: string, reader: string, extra: Partial<StatsOpinion>) {
  n += 1;
  return {
    id: `a${n}`,
    task,
    target,
    reader,
    consensus: false,
    done: true,
    site: dataset.patients.find((p) => p.id === target)?.site ?? "mo",
    series: null,
    date: Date.UTC(2026, 9, 1),
    ...extra,
  } satisfies StatsOpinion;
}

describe("dataset figures", () => {
  it("counts patients, studies, series and images by site, modality and timepoint", () => {
    const input: StatsInput = {
      tasks: [],
      opinions: [],
      dataset,
      masks: [],
      maskExtents: [],
      pairs: [],
    };
    const { dataset: figures } = computeStats(input, {});
    expect(figures).toMatchObject({ patients: 3, studies: 3, series: 3, images: 170 });
    expect(figures.bySite.find((c) => c.key === "mo")).toMatchObject({
      patients: 2,
      studies: 2,
      series: 2,
      images: 120,
    });
    expect(figures.byModality.find((c) => c.key === "ct")).toMatchObject({
      patients: 2,
      series: 2,
      images: 150,
    });
    expect(figures.byTimepoint.find((c) => c.key === "")).toMatchObject({ studies: 1, series: 1 });
  });

  it("filters by site and modality", () => {
    const input: StatsInput = {
      tasks: [],
      opinions: [],
      dataset,
      masks: [],
      maskExtents: [],
      pairs: [],
    };
    expect(computeStats(input, { site: "bo" }).dataset).toMatchObject({
      patients: 1,
      series: 1,
      images: 50,
    });
    expect(computeStats(input, { modality: "mr" }).dataset).toMatchObject({
      patients: 1,
      studies: 1,
      series: 1,
      images: 20,
    });
  });
});

describe("answers", () => {
  const answers = [
    ["p1", "low", "low"],
    ["p2", "high", "high"],
    ["p3", "high", "low"],
  ] as const;
  const opinions = answers.flatMap(([target, a, b]) => [
    opinion("grade", target, "ann", { value: a }),
    opinion("grade", target, "bob", { value: b }),
  ]);

  it("gives pairs, group figures, progress and each reader's figures", () => {
    const { tasks } = computeStats(
      { tasks: [grade], opinions, dataset, masks: [], maskExtents: [], pairs: [] },
      {},
    );
    const stats = tasks[0];
    expect(stats).toMatchObject({ targets: 3, completed: 3, opinions: 6, shared: 3 });
    const kappa = cohenKappa(["low", "high", "high"], ["low", "high", "low"]);
    const pair = stats?.pairs[0];
    expect(pair).toMatchObject({ a: "ann", b: "bob" });
    expect(pair?.figures.find((f) => f.measure === "cohen")).toEqual({
      measure: "cohen",
      value: kappa,
      items: 3,
    });
    expect(pair?.figures.find((f) => f.measure === "percent")?.value).toBeCloseTo(2 / 3, 12);
    expect(stats?.group.map((f) => f.measure)).toEqual(["fleiss", "alpha-nominal"]);
    expect(stats?.readers.find((r) => r.reader === "ann")).toMatchObject({
      items: 3,
      distribution: { low: 1, high: 2 },
    });
    expect(stats?.distribution).toEqual([
      { category: "low", count: 3 },
      { category: "high", count: 3 },
    ]);
  });

  it("compares readers with the recorded consensus, else the rule's", () => {
    const consensus = opinion("grade", "p3", "", { value: "high", consensus: true });
    const { tasks } = computeStats(
      {
        tasks: [grade],
        opinions: [...opinions, consensus],
        dataset,
        masks: [],
        maskExtents: [],
        pairs: [],
      },
      {},
    );
    const ann = tasks[0]?.readers.find((r) => r.reader === "ann");
    // p1 and p2 agree (their own consensus); p3's recorded consensus is "high": ann agrees on all.
    expect(ann?.withConsensus.find((f) => f.measure === "percent")).toEqual({
      measure: "percent",
      value: 1,
      items: 3,
    });
    const bob = tasks[0]?.readers.find((r) => r.reader === "bob");
    expect(bob?.withConsensus.find((f) => f.measure === "percent")?.value).toBeCloseTo(2 / 3, 12);
  });

  it("applies the reader, date and task filters", () => {
    const late = opinion("grade", "p1", "cyd", { value: "low", date: Date.UTC(2026, 9, 9) });
    const input = {
      tasks: [grade],
      opinions: [...opinions, late],
      dataset,
      masks: [],
      maskExtents: [],
      pairs: [],
    };
    const result = computeStats(input, { reader: "cyd" });
    expect(result.tasks[0]?.readers.map((r) => r.reader)).toEqual(["cyd"]);
    expect(result.tasks[0]?.pairs.every((p) => p.a === "cyd" || p.b === "cyd")).toBe(true);
    const before = computeStats(input, { to: Date.UTC(2026, 9, 1) });
    expect(before.readers).toEqual(["ann", "bob"]);
    expect(computeStats(input, { from: Date.UTC(2026, 9, 9) }).readers).toEqual(["cyd"]);
    expect(computeStats(input, { task: "other" }).tasks).toEqual([]);
  });

  it("splits a multiple choice into one yes/no unit per option", () => {
    const multi: StatsTask = { ...grade, id: "signs", kind: "set", categories: ["a", "b"] };
    const sets = [
      opinion("signs", "p1", "ann", { value: ["a"] }),
      opinion("signs", "p1", "bob", { value: ["a", "b"] }),
    ];
    const { tasks } = computeStats(
      { tasks: [multi], opinions: sets, dataset, masks: [], maskExtents: [], pairs: [] },
      {},
    );
    expect(tasks[0]?.pairs[0]?.figures.find((f) => f.measure === "percent")).toEqual({
      measure: "percent",
      value: 0.5,
      items: 2,
    });
    expect(tasks[0]?.distribution).toEqual([
      { category: "a", count: 2 },
      { category: "b", count: 1 },
    ]);
  });

  it("uses ICC(2,1) when the same readers rate every item, else ICC(1,1)", () => {
    const size: StatsTask = {
      ...grade,
      id: "size",
      kind: "interval",
      categories: [],
      rule: "median",
    };
    const values = [
      opinion("size", "p1", "ann", { value: 10 }),
      opinion("size", "p1", "bob", { value: 11 }),
      opinion("size", "p2", "ann", { value: 20 }),
      opinion("size", "p2", "bob", { value: 19 }),
      opinion("size", "p3", "ann", { value: 30 }),
      opinion("size", "p3", "bob", { value: 32 }),
    ];
    const complete = computeStats(
      { tasks: [size], opinions: values, dataset, masks: [], maskExtents: [], pairs: [] },
      {},
    );
    expect(complete.tasks[0]?.group[0]?.measure).toBe("icc2");
    expect(complete.tasks[0]?.group[0]?.value).toBeGreaterThan(0.95);
    expect(complete.tasks[0]?.readers[0]?.median).toBe(20);
    const mixed = [...values, opinion("size", "p3", "cyd", { value: 31 })];
    expect(
      computeStats(
        { tasks: [size], opinions: mixed, dataset, masks: [], maskExtents: [], pairs: [] },
        {},
      ).tasks[0]?.group[0]?.measure,
    ).toBe("icc1");
  });
});

describe("shapes", () => {
  const box = (min: [number, number], max: [number, number]): Selector => ({
    space: "pixel",
    geometry: { type: "Box", min, max },
  });

  it("measures the overlap of boxes and polygons by area", () => {
    const overlap = shapeOverlap([box([0, 0], [10, 10])], [box([5, 0], [15, 10])]);
    expect(overlap.a).toBeCloseTo(100, 0);
    expect(overlap.both).toBeCloseTo(50, 0);
    const square: Selector = {
      space: "pixel",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
        ],
      },
    };
    const same = shapeOverlap([square], [box([0, 0], [10, 10])]);
    expect(same.both / same.a).toBeCloseTo(1, 2);
    // Different frames do not overlap.
    const later: Selector = {
      space: "pixel",
      frame: 1,
      geometry: { type: "Box", min: [0, 0], max: [10, 10] },
    };
    const other = shapeOverlap([box([0, 0], [10, 10])], [later]);
    expect(other.both).toBe(0);
  });

  it("compares mesh regions by their vertices and leaves landmarks out", () => {
    const region = (...indices: [number, ...number[]]): Selector => ({
      space: "mesh",
      geometry: { type: "VertexSet", indices },
    });
    const landmark: Selector = {
      space: "mesh",
      geometry: { type: "Point", coordinates: [1, 2, 3] },
    };
    expect(planesOf(region(1, 2))).toEqual([]);
    const overlap = shapeOverlap([region(1, 2, 3), region(3, 4), landmark], [region(2, 3, 9)]);
    expect(overlap).toEqual({ a: 4, b: 3, both: 2 });
  });

  it("puts volume shapes on their slices", () => {
    const flat: Selector = {
      space: "voxel",
      frameOfReference: "series",
      geometry: { type: "Box", min: [1, 1, 4], max: [5, 5, 4] },
    };
    expect(planesOf(flat).map(([plane]) => plane)).toEqual(["voxel:2:4"]);
    const thick: Selector = {
      space: "voxel",
      frameOfReference: "series",
      geometry: { type: "Box", min: [1, 1, 4], max: [5, 5, 6] },
    };
    expect(planesOf(thick).map(([plane]) => plane)).toEqual([
      "voxel:2:4",
      "voxel:2:5",
      "voxel:2:6",
    ]);
    expect(planesOf({ space: "pixel", geometry: { type: "Point", coordinates: [1, 1] } })).toEqual(
      [],
    );
  });

  it("gives Dice and IoU per pair, a label one reader missed counting as no overlap", () => {
    const shape: StatsTask = { ...grade, id: "box", level: "series", kind: "shape" };
    const opinions = [
      opinion("box", "x1", "ann", { shape: { label: "tumour", selector: box([0, 0], [10, 10]) } }),
      opinion("box", "x1", "bob", { shape: { label: "tumour", selector: box([0, 0], [10, 10]) } }),
      opinion("box", "x1", "bob", { shape: { label: "cyst", selector: box([20, 20], [30, 30]) } }),
    ];
    const { tasks } = computeStats(
      { tasks: [shape], opinions, dataset, masks: [], maskExtents: [], pairs: [] },
      {},
    );
    const dice = tasks[0]?.pairs[0]?.figures.find((f) => f.measure === "dice");
    expect(dice?.items).toBe(2);
    expect(dice?.value).toBeCloseTo(0.5, 2);
    expect(tasks[0]?.distribution.find((d) => d.category === "cyst")?.count).toBe(1);
  });
});

describe("masks", () => {
  it("averages the mask comparisons made, between readers and with the consensus", () => {
    const seg: StatsTask = {
      ...grade,
      id: "seg",
      level: "series",
      kind: "mask",
      categories: ["l"],
    };
    const opinions = [
      opinion("seg", "x1", "ann", { labels: ["l"] }),
      opinion("seg", "x1", "bob", { labels: ["l"] }),
      opinion("seg", "x1", "", { labels: ["l"], consensus: true }),
    ];
    const masks = [
      {
        task: "seg",
        target: "x1",
        a: "ann",
        b: "bob",
        label: "l",
        overlap: { a: 4, b: 4, both: 2 },
      },
      { task: "seg", target: "x1", a: "ann", b: "", label: "l", overlap: { a: 4, b: 4, both: 4 } },
    ];
    const before = computeStats(
      { tasks: [seg], opinions, dataset, masks: [], maskExtents: [], pairs: [] },
      {},
    );
    expect(before.tasks[0]).toMatchObject({ maskTargets: 1, pairs: [] });
    const { tasks } = computeStats(
      { tasks: [seg], opinions, dataset, masks, maskExtents: [], pairs: [] },
      {},
    );
    expect(tasks[0]?.group).toEqual([
      { measure: "dice", value: 0.5, items: 1 },
      { measure: "iou", value: 1 / 3, items: 1 },
    ]);
    expect(tasks[0]?.readers.find((r) => r.reader === "ann")?.withConsensus[0]).toEqual({
      measure: "dice",
      value: 1,
      items: 1,
    });
  });

  it("lists a video's masks as hard examples frame by frame", () => {
    const seg: StatsTask = {
      ...grade,
      id: "seg",
      level: "asset",
      kind: "mask",
      categories: ["l"],
    };
    const opinions = [
      opinion("seg", "v1", "ann", { labels: ["l"], frame: 3 }),
      opinion("seg", "v1", "bob", { labels: ["l"], frame: 3 }),
      opinion("seg", "v1", "ann", { labels: ["l"], frame: 9 }),
      opinion("seg", "v1", "bob", { labels: ["l"], frame: 9 }),
      opinion("seg", "v1", "cid", { labels: ["l"], frame: 9 }),
    ];
    const pair = (frame: number, a: string, b: string, both: number) => ({
      task: "seg",
      target: "v1",
      frame,
      a,
      b,
      label: "l",
      overlap: { a: 4, b: 4, both },
    });
    const masks = [pair(3, "ann", "bob", 1), pair(9, "ann", "bob", 4), pair(9, "ann", "cid", 2)];
    const { tasks } = computeStats(
      { tasks: [seg], opinions, dataset, masks, maskExtents: [], pairs: [] },
      {},
    );
    expect(tasks[0]?.hard).toEqual([
      { target: "v1", frame: 3, readers: 2, basis: "overlap", score: 0.75 },
      { target: "v1", frame: 9, readers: 3, basis: "overlap", score: 0.25 },
    ]);
  });
});

describe("measurement shapes in the overlap", () => {
  it("compares an oriented box and an ellipse by their outlines; lines have no area", () => {
    const box = planesOf({
      space: "pixel",
      geometry: {
        type: "OrientedBox",
        center: [5, 5],
        axes: [
          [5, 0],
          [0, 5],
        ],
      },
    });
    expect(box).toHaveLength(1);
    expect(box[0]?.[1]).toMatchObject({ kind: "polygon" });
    const ellipse = planesOf({
      space: "patient-LPS",
      frameOfReference: "series",
      geometry: {
        type: "Ellipse",
        center: [0, 0, 4],
        axes: [
          [3, 0, 0],
          [0, 2, 0],
        ],
      },
    });
    expect(ellipse[0]?.[0]).toBe("lps:series:2:4");
    expect(
      planesOf({
        space: "pixel",
        geometry: {
          type: "LineString",
          coordinates: [
            [0, 0],
            [1, 1],
          ],
        },
      }),
    ).toEqual([]);
  });
});

describe("the dataset for deep learning", () => {
  const empty = { masks: [], maskExtents: [], pairs: [] };
  const answers = [
    ["p1", "low", "low", "low"],
    ["p2", "high", "high", "low"],
    ["p3", "high", "low", "low"],
  ] as const;
  const opinions = answers.flatMap(([target, a, b, c]) => [
    opinion("grade", target, "ann", { value: a }),
    opinion("grade", target, "bob", { value: b }),
    opinion("grade", target, "cy", { value: c }),
  ]);

  it("counts series by scanner, pixel spacing and slice thickness", () => {
    const rows: DatasetRows = {
      ...dataset,
      series: dataset.series.map((row, i) =>
        i === 0 ? { ...row, scanner: "ACME 9", spacing: 0.703125, thickness: 1.25 } : row,
      ),
    };
    const figures = computeStats({ tasks: [], opinions: [], dataset: rows, ...empty }, {}).dataset;
    expect(figures.byScanner.map(({ key, series }) => [key, series])).toEqual([
      ["ACME 9", 1],
      ["", 2],
    ]);
    expect(figures.bySpacing.find((c) => c.key === "0.7")).toMatchObject({ series: 1 });
    expect(figures.byThickness.find((c) => c.key === "1.25")).toMatchObject({ images: 100 });
  });

  it("gives label prevalence, coverage per site and hard examples with soft labels", () => {
    const { tasks } = computeStats({ tasks: [grade], opinions, dataset, ...empty }, {});
    const stats = tasks[0];
    expect(stats?.annotated).toBe(3);
    expect(stats?.prevalence).toEqual([
      { label: "low", targets: 3 },
      { label: "high", targets: 2 },
    ]);
    expect(stats?.coverage).toEqual([
      { site: "bo", targets: 1, annotated: 1 },
      { site: "mo", targets: 2, annotated: 2 },
    ]);
    // p1 unanimous (left out); p2 and p3 one against two.
    expect(stats?.hard.map(({ target }) => target)).toEqual(["p2", "p3"]);
    expect(stats?.hard[0]?.score).toBeCloseTo(1 / 3, 12);
    expect(stats?.hard[0]?.soft).toEqual([
      { category: "high", share: 2 / 3 },
      { category: "low", share: 1 / 3 },
    ]);
  });

  it("ranks numbers by their spread", () => {
    const size: StatsTask = {
      id: "size",
      level: "patient",
      readers: 2,
      kind: "interval",
      categories: [],
      rule: "mean",
    };
    const values = [
      opinion("size", "p1", "ann", { value: 10 }),
      opinion("size", "p1", "bob", { value: 14 }),
      opinion("size", "p2", "ann", { value: 3 }),
      opinion("size", "p2", "bob", { value: 4 }),
    ];
    const { tasks } = computeStats({ tasks: [size], opinions: values, dataset, ...empty }, {});
    expect(tasks[0]?.hard.map(({ target, basis, score }) => [target, basis, score])).toEqual([
      ["p1", "spread", 4],
      ["p2", "spread", 1],
    ]);
    expect(tasks[0]?.prevalence).toEqual([]);
  });

  it("summarises extents per label and unit, masks' volumes once read", () => {
    const seg: StatsTask = {
      id: "seg",
      level: "series",
      readers: 1,
      kind: "mask",
      categories: ["liver", "spleen"],
      rule: "staple",
      extent: "volume",
    };
    const masks = [
      opinion("seg", "x1", "ann", { labels: ["liver"] }),
      opinion("seg", "x3", "ann", { labels: ["liver", "spleen"] }),
    ];
    const extents = [
      { task: "seg", target: "x1", reader: "ann", label: "liver", value: 1000, unit: "mm3" },
      { task: "seg", target: "x3", reader: "ann", label: "liver", value: 3000, unit: "mm3" },
      { task: "seg", target: "x3", reader: "ann", label: "spleen", value: 200, unit: "mm3" },
      // A reader whose mask is no longer counted.
      { task: "seg", target: "x3", reader: "gone", label: "liver", value: 9, unit: "mm3" },
    ];
    const { tasks } = computeStats(
      { tasks: [seg], opinions: masks, dataset, ...empty, maskExtents: extents },
      {},
    );
    expect(tasks[0]?.extents).toEqual([
      { label: "liver", unit: "mm3", n: 2, median: 2000, min: 1000, max: 3000 },
      { label: "spleen", unit: "mm3", n: 1, median: 200, min: 200, max: 200 },
    ]);
    expect(tasks[0]?.maskCount).toBe(2);
  });

  it("reads masks' volumes from their bodies' voxel counts, not again once read", () => {
    const seg: StatsTask = {
      id: "seg",
      level: "series",
      readers: 1,
      kind: "mask",
      categories: ["liver"],
      rule: "staple",
      extent: "volume",
    };
    const masks = [
      // Counted when saved.
      opinion("seg", "x1", "ann", {
        labels: ["liver"],
        extent: [{ label: "liver", value: 1000, unit: "mm3" }],
      }),
      // Saved without counts: its volume once read.
      opinion("seg", "x2", "ann", { labels: ["liver"] }),
    ];
    const extents = [
      { task: "seg", target: "x1", reader: "ann", label: "liver", value: 1000, unit: "mm3" },
      { task: "seg", target: "x2", reader: "ann", label: "liver", value: 3000, unit: "mm3" },
    ];
    const before = computeStats({ tasks: [seg], opinions: masks, dataset, ...empty }, {});
    expect(before.tasks[0]?.extents).toEqual([
      { label: "liver", unit: "mm3", n: 1, median: 1000, min: 1000, max: 1000 },
    ]);
    const { tasks } = computeStats(
      { tasks: [seg], opinions: masks, dataset, ...empty, maskExtents: extents },
      {},
    );
    expect(tasks[0]?.extents).toEqual([
      { label: "liver", unit: "mm3", n: 2, median: 2000, min: 1000, max: 3000 },
    ]);
  });
});

describe("comparisons the types declare", () => {
  const empty = { masks: [], maskExtents: [] };
  const phase: StatsTask = {
    id: "phase",
    level: "series",
    readers: 2,
    kind: "overlap",
    categories: ["cut"],
    rule: "adjudicator",
    extent: "duration",
  };
  const mark: StatsTask = { ...phase, id: "mark", kind: "distance", extent: undefined };

  it("averages Dice and IoU over each label's overlap", () => {
    const opinions = ["x1", "x3"].flatMap((target) => [
      opinion("phase", target, "ann", { labels: ["cut"] }),
      opinion("phase", target, "bob", { labels: ["cut"] }),
    ]);
    const pairs = [
      {
        task: "phase",
        target: "x1",
        a: "ann",
        b: "bob",
        overlaps: [{ label: "cut", a: 10, b: 10, both: 5 }],
      },
      {
        task: "phase",
        target: "x3",
        a: "ann",
        b: "bob",
        overlaps: [{ label: "cut", a: 4, b: 4, both: 4 }],
      },
      // A comparison of a reader filtered out is left out.
      {
        task: "phase",
        target: "x3",
        a: "ann",
        b: "zed",
        overlaps: [{ label: "cut", a: 4, b: 0, both: 0 }],
      },
    ];
    const { tasks } = computeStats({ tasks: [phase], opinions, dataset, ...empty, pairs }, {});
    expect(tasks[0]?.group).toEqual([
      // Two items resampled: their Dice, 0.5 and 1, bound the interval.
      { measure: "dice", value: 0.75, items: 2, low: 0.5, high: 1 },
      { measure: "iou", value: (1 / 3 + 1) / 2, items: 2 },
    ]);
    expect(tasks[0]?.pairs).toHaveLength(1);
    expect(tasks[0]?.hard).toEqual([{ target: "x1", readers: 2, basis: "overlap", score: 0.5 }]);
  });

  it("averages distances with their unit", () => {
    const opinions = [
      opinion("mark", "x1", "ann", { labels: ["cut"] }),
      opinion("mark", "x1", "bob", { labels: ["cut"] }),
    ];
    const pairs = [
      {
        task: "mark",
        target: "x1",
        a: "ann",
        b: "bob",
        distances: [
          { label: "cut", distance: 2, unit: "mm", a: 1, b: 1 },
          { label: "other", distance: null, unit: "mm", a: 1, b: 0 },
        ],
      },
    ];
    const { tasks } = computeStats({ tasks: [mark], opinions, dataset, ...empty, pairs }, {});
    expect(tasks[0]?.group).toEqual([{ measure: "distance", value: 2, items: 1, unit: "mm" }]);
    expect(tasks[0]?.hard).toEqual([
      { target: "x1", readers: 2, basis: "distance", score: 2, unit: "mm" },
    ]);
  });
});

describe("confidence intervals", () => {
  it("bootstraps the main group figure over items, seeded", () => {
    // Forty patients: two readers agree on thirty, disagree on ten.
    const opinions: StatsOpinion[] = [];
    for (let i = 0; i < 40; i += 1) {
      const a = i % 2 === 0 ? "low" : "high";
      const b = i < 10 ? (a === "low" ? "high" : "low") : a;
      opinions.push(opinion("grade", `t${i}`, "u1", { value: a }));
      opinions.push(opinion("grade", `t${i}`, "u2", { value: b }));
    }
    const input: StatsInput = {
      tasks: [grade],
      opinions,
      dataset,
      masks: [],
      maskExtents: [],
      pairs: [],
    };
    const [stats] = computeStats(input, {}).tasks;
    const fleiss = stats?.group[0];
    expect(fleiss?.measure).toBe("fleiss");
    expect(fleiss?.value).toBeCloseTo(0.5, 5);
    expect(fleiss?.low).toBeLessThan(0.5);
    expect(fleiss?.high).toBeGreaterThan(0.5);
    expect(fleiss?.low).toBeGreaterThan(0);
    expect(fleiss?.high).toBeLessThan(0.9);
    // Only the main figure has one; the same data give the same interval.
    expect(stats?.group[1]?.low).toBeUndefined();
    const [again] = computeStats(input, {}).tasks;
    expect(again?.group[0]).toEqual(fleiss);
  });

  it("gives none with fewer than two items or a constant statistic", () => {
    expect(bootstrapInterval([[1]], () => 1)).toBeUndefined();
    expect(bootstrapInterval([[1], [1], [1]], () => null)).toBeUndefined();
    const found = bootstrapInterval(
      [[0], [1], [0], [1]],
      (units) => mean(units as number[]) ?? null,
    );
    expect(found?.low).toBeGreaterThanOrEqual(0);
    expect(found?.high).toBeLessThanOrEqual(1);
    expect((found?.low ?? 1) < (found?.high ?? 0)).toBe(true);
  });

  it("keeps a multiple choice's options of one item together", () => {
    const seen: number[] = [];
    bootstrapInterval(
      [
        ["a", "a"],
        ["b", "b", "b"],
      ],
      (units) => {
        seen.push(units.length);
        return units.length;
      },
    );
    expect(seen.every((n) => n === 4 || n === 5 || n === 6)).toBe(true);
  });
});
