import type { AnnotationLogBatch, AnnotationLogEvent } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { effortStats, type LogBatchRead, visitsOf } from "./effort.ts";

const P1 = "01900000-0000-7000-8000-000000000001";
const P2 = "01900000-0000-7000-8000-000000000002";
const S1 = "01900000-0000-7000-8000-0000000000a1";
const S2 = "01900000-0000-7000-8000-0000000000a2";
const S3 = "01900000-0000-7000-8000-0000000000a3";

const at = (minute: number) => new Date(Date.UTC(2026, 9, 1, 9, minute)).toISOString();

function batch(
  reader: string,
  session: string,
  seq: number,
  events: AnnotationLogEvent[],
  { discarded = false, level = "full" as "full" | "aggregate" } = {},
): LogBatchRead {
  const document: AnnotationLogBatch = { session, seq, level, events };
  return { reader, discarded, document };
}

const visit = (patient: string, minute: number, activeMs: number, counts = {}) =>
  ({
    at: at(minute),
    type: "summary",
    item: { patient },
    activeMs,
    counts,
  }) satisfies AnnotationLogEvent;

describe("annotation effort", () => {
  // Ann visits P1 (two batches) then P2; Bob visits P1 in an aggregate log, in a deleted session.
  const batches = [
    batch("ann", S1, 1, [
      {
        at: at(2),
        type: "stroke",
        item: { patient: P1 },
        task: "mask",
        added: 120,
        removed: 20,
      },
      visit(P1, 3, 60_000, { stroke: 2, edit: 1, undo: 1 }),
      { at: at(4), type: "edit", item: { patient: P2 }, task: "grade", action: "add", count: 2 },
      visit(P2, 5, 20_000, { edit: 2 }),
    ]),
    batch("ann", S1, 0, [
      { at: at(1), type: "item-open", item: { patient: P1 } },
      {
        at: at(1),
        type: "stroke",
        item: { patient: P1 },
        task: "mask",
        added: 30,
        removed: 0,
      },
      { at: at(1), type: "assist", item: { patient: P1 }, task: "mask", action: "request" },
      { at: at(1), type: "assist", item: { patient: P1 }, task: "mask", action: "result" },
      { at: at(1), type: "edit", item: { patient: P1 }, task: "grade", action: "add" },
    ]),
    batch("bob", S2, 0, [visit(P1, 9, 100_000, { stroke: 5, redo: 1 })], {
      discarded: true,
      level: "aggregate",
    }),
    batch("bob", S3, 0, [visit(P2, 10, 40_000, {})]),
  ];
  const visits = visitsOf(batches);
  const context = {
    siteOf: (patient: string) => (patient === P1 ? "mo" : "bo"),
    modalityOf: () => undefined,
    levels: new Map([
      ["mask", "patient" as const],
      ["grade", "patient" as const],
    ]),
    arms: [
      {
        task: "mask",
        targets: [
          { target: P1, offered: true },
          { target: P2, offered: false },
        ],
      },
    ],
  };

  it("reads one visit per summary, with each task's work during it", () => {
    expect(visits).toHaveLength(4);
    const first = visits.find((v) => v.reader === "ann" && v.item.patient === P1);
    expect(first?.activeMs).toBe(60_000);
    expect(first?.tasks).toEqual({
      mask: { edits: 0, strokes: 2, added: 150, removed: 20, assists: 1, targets: [] },
      grade: { edits: 1, strokes: 0, added: 0, removed: 0, assists: 0, targets: [] },
    });
    const second = visits.find((v) => v.reader === "ann" && v.item.patient === P2);
    expect(second?.tasks).toEqual({
      grade: { edits: 2, strokes: 0, added: 0, removed: 0, assists: 0, targets: [] },
    });
    expect(visits.find((v) => v.session === S2)?.tasks).toEqual({});
  });

  it("gives the figures per annotator and task", () => {
    const stats = effortStats(visits, {}, context);
    expect(stats).toMatchObject({
      visits: 4,
      sessions: 3,
      discarded: 1,
      activeMs: 220_000,
      median: 50_000,
    });
    expect(stats.readers.map((r) => [r.reader, r.visits, r.activeMs, r.strokes, r.redo])).toEqual([
      ["ann", 2, 80_000, 2, 0],
      ["bob", 2, 140_000, 5, 1],
    ]);
    expect(stats.tasks.map((t) => [t.task, t.visits, t.edits, t.strokes, t.added])).toEqual([
      ["grade", 2, 3, 0, 0],
      ["mask", 1, 0, 2, 150],
    ]);
    expect(stats.arms).toEqual([{ task: "mask", offered: true, visits: 1, median: 60_000 }]);
  });

  it("keeps second readings of hidden repeat items apart", () => {
    const again = { patient: P1, reading: 2 as const };
    const repeat = visitsOf([
      ...batches,
      batch("ann", S1, 2, [
        { at: at(6), type: "edit", item: again, task: "grade", action: "add" },
        { at: at(7), type: "summary", item: again, activeMs: 30_000, counts: { edit: 1 } },
      ]),
    ]);
    expect(repeat).toHaveLength(5);
    const stats = effortStats(repeat, {}, context);
    // The first readings' figures are as before.
    expect(stats).toMatchObject({ visits: 4, sessions: 3, activeMs: 220_000, median: 50_000 });
    expect(stats.tasks.find((t) => t.task === "grade")?.visits).toBe(2);
    expect(stats.second).toEqual({ visits: 1, readers: 1, activeMs: 30_000, median: 30_000 });
    expect(effortStats(visits, {}, context).second.visits).toBe(0);
  });

  it("follows the filters", () => {
    expect(effortStats(visits, { reader: "bob" }, context).visits).toBe(2);
    expect(effortStats(visits, { site: "bo" }, context).visits).toBe(2);
    expect(effortStats(visits, { task: "mask" }, context).tasks.map((t) => t.task)).toEqual([
      "mask",
    ]);
    const day = Date.UTC(2026, 9, 2);
    expect(effortStats(visits, { from: day }, context).visits).toBe(0);
    expect(effortStats(visits, { modality: "ct" }, context).visits).toBe(0);
  });
});

describe("annotation effort of asset-level tasks with randomised AI help", () => {
  const I1 = "01900000-0000-7000-8000-0000000000b1";
  const I2 = "01900000-0000-7000-8000-0000000000b2";
  const I3 = "01900000-0000-7000-8000-0000000000b3";
  const edit = (minute: number, image: string) =>
    ({
      at: at(minute),
      type: "edit",
      item: { patient: P1, series: S1 },
      task: "lesion",
      target: { kind: "asset", id: image },
      action: "add",
    }) satisfies AnnotationLogEvent;
  const summary = (minute: number, activeMs: number) =>
    ({
      at: at(minute),
      type: "summary",
      item: { patient: P1, series: S1 },
      activeMs,
      counts: {},
    }) satisfies AnnotationLogEvent;
  // Three visits of the series: images with help, without, and both.
  const visits = visitsOf([
    batch("ann", S1, 0, [
      edit(1, I1),
      edit(1, I1),
      summary(2, 10_000),
      edit(3, I2),
      summary(4, 30_000),
      edit(5, I1),
      edit(5, I2),
      summary(6, 50_000),
    ]),
  ]);
  const context = {
    siteOf: () => "mo",
    modalityOf: () => undefined,
    levels: new Map([["lesion", "asset" as const]]),
    arms: [
      {
        task: "lesion",
        targets: [
          { target: I1, offered: true },
          { target: I2, offered: false },
          { target: I3, offered: true },
        ],
      },
    ],
  };

  it("names the images each visit worked on", () => {
    expect(visits.map((v) => v.tasks.lesion?.targets)).toEqual([[I1], [I2], [I1, I2]]);
  });

  it("counts a visit in the arm of its images, in neither across both", () => {
    expect(effortStats(visits, {}, context).arms).toEqual([
      { task: "lesion", offered: true, visits: 1, median: 10_000 },
      { task: "lesion", offered: false, visits: 1, median: 30_000 },
    ]);
  });
});
