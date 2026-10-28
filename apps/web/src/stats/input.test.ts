import { classificationTypes } from "@yggdrasil/annotation-classification";
import { geometryTypes } from "@yggdrasil/annotation-geometry";
import { segmentationTypes } from "@yggdrasil/annotation-segmentation";
import { temporalTypes } from "@yggdrasil/annotation-temporal";
import { valueTypes } from "@yggdrasil/annotation-values";
import { PluginRegistry } from "@yggdrasil/plugin-api";
import type { Manifest } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import type { Annotation, OpenedAnnotation } from "../annotate/api.ts";
import { CORRECTION } from "./compute.ts";
import {
  acquisitionOf,
  adoptions,
  confidenceRatings,
  correctionPlace,
  finalCorrections,
  knownAnswerOf,
  maskExtent,
  pairComparisons,
  snapshotRows,
  statsInput,
  statsOpinion,
  statsTasks,
} from "./input.ts";

const registry = new PluginRegistry();
for (const type of [
  ...classificationTypes,
  ...valueTypes,
  ...segmentationTypes,
  ...geometryTypes,
  ...temporalTypes,
]) {
  registry.registerAnnotationType(type);
}

const manifest = {
  manifestVersion: 1,
  modalities: [{ id: "ct", plugin: "ygg.volume@1" }],
  tasks: [
    {
      id: "grade",
      name: "Grade",
      type: "ygg.classification.ordinal@1",
      level: "patient",
      readers: 2,
      config: {
        scale: [
          { id: "g1", name: "1" },
          { id: "g2", name: "2" },
        ],
      },
    },
    { id: "ok", name: "OK", type: "ygg.classification.boolean@1", level: "patient" },
    { id: "size", name: "Size", type: "ygg.value.number@1", level: "patient", consensus: "mean" },
    { id: "note", name: "Note", type: "ygg.value.text@1", level: "patient" },
    {
      id: "seg",
      name: "Seg",
      type: "ygg.segmentation.labelmap@1",
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "liver", name: "Liver", color: "#E5484D" }] },
    },
  ],
} as unknown as Manifest;

function opened(task: string, type: string, body: object, extra: Partial<Annotation> = {}) {
  const row = {
    id: "a1",
    task: `${task}@1`,
    type,
    target: { kind: "patient", id: "p1" },
    status: "submitted",
    revision: 1,
    modified: "2026-10-11T10:00:00Z",
    deletedAt: null,
    seriesId: null,
    siteId: "site",
    provenance: { actor: { kind: "user", id: "u1" }, method: "manual" },
    ...extra,
  } as unknown as Annotation;
  return { row, body } satisfies OpenedAnnotation;
}

describe("the statistics' input", () => {
  const tasks = statsTasks(manifest, registry);

  it("gives each task the scale its type compares on", () => {
    expect(
      tasks.map(({ id, kind, categories, rule, readers }) => [id, kind, categories, rule, readers]),
    ).toEqual([
      ["grade", "ordinal", ["g1", "g2"], "median", 2],
      ["ok", "nominal", ["yes", "no"], "majority-vote", 1],
      ["size", "interval", [], "mean", 1],
      ["note", "none", [], "adjudicator", 1],
      ["seg", "mask", ["liver"], "staple", 1],
    ]);
  });

  it("reads opinions, not drafts or corrections", () => {
    const [grade, ok, size] = tasks;
    expect(
      statsOpinion(
        opened("grade", "ygg.classification.ordinal@1", { level: "g2" }),
        grade,
        registry,
      ),
    ).toMatchObject({
      reader: "u1",
      value: "g2",
      done: true,
      site: "site",
      date: Date.parse("2026-10-11T10:00:00Z"),
    });
    expect(
      statsOpinion(opened("ok", "ygg.classification.boolean@1", { value: false }), ok, registry)
        ?.value,
    ).toBe("no");
    expect(
      statsOpinion(
        opened("size", "ygg.value.number@1", { value: 4 }, { status: "draft" }),
        size,
        registry,
      ),
    ).toBeUndefined();
    expect(
      statsOpinion(
        opened("size", "ygg.value.number@1", { value: 4 }, { correction: true }),
        size,
        registry,
      ),
    ).toBeUndefined();
  });

  it("leaves out a revision its author did not sign", () => {
    const [grade] = tasks;
    const item = opened("grade", "ygg.classification.ordinal@1", { level: "g2" });
    expect(
      statsOpinion(
        { ...item, authorship: { verified: false, reason: "unsigned" } },
        grade,
        registry,
      ),
    ).toBeUndefined();
    expect(
      statsOpinion(
        { ...item, authorship: { verified: true, signer: "u1", current: true } },
        grade,
        registry,
      ),
    ).toMatchObject({ value: "g2" });
  });

  it("marks a consensus and a processor's proposal", () => {
    const [grade] = tasks;
    const consensus = statsOpinion(
      opened("grade", "ygg.classification.ordinal@1", { level: "g1" }, { consensus: "median" }),
      grade,
      registry,
    );
    expect(consensus).toMatchObject({ consensus: true, reader: "" });
    const proposal = statsOpinion(
      opened("grade", "ygg.classification.ordinal@1", { level: "g1" }, {
        status: "proposal",
        provenance: { actor: { kind: "processor", id: "net", version: "1" }, method: "automatic" },
      } as Partial<Annotation>),
      grade,
      registry,
    );
    expect(proposal).toMatchObject({ reader: "processor:net", done: false });
  });

  it("names a mask's labels", () => {
    const seg = tasks[4];
    const mask = statsOpinion(
      opened("seg", "ygg.segmentation.labelmap@1", {
        mask: { asset: "0192f0f0-0000-7000-8000-000000000001", encoding: "nifti+gzip" },
        segments: [{ value: 1, label: "liver" }],
      }),
      seg,
      registry,
    );
    expect(mask?.labels).toEqual(["liver"]);
    expect(mask?.extent).toBeUndefined();
  });

  it("reads a mask's volumes from its body's voxel counts", () => {
    const seg = tasks[4];
    const body = {
      mask: { asset: "0192f0f0-0000-7000-8000-000000000001", encoding: "nifti+gzip" },
      segments: [{ value: 1, label: "liver", voxels: 40 }],
    };
    const geometry = { dimensions: [4, 4, 4], spacing: [0.5, 0.5, 2] } as never;
    const onSeries = statsOpinion(
      opened("seg", "ygg.segmentation.labelmap@1", body, {
        target: { kind: "series", id: "s1" },
        seriesId: "s1",
      } as Partial<Annotation>),
      seg,
      registry,
      { geometryOf: () => geometry },
    );
    expect(onSeries?.extent).toEqual([{ label: "liver", value: 20, unit: "mm3" }]);
    // A video frame's mask: pixels, and its frame.
    const onFrame = statsOpinion(
      opened("seg", "ygg.segmentation.labelmap@1", body, {
        target: { kind: "asset", id: "v1" },
        seriesId: "s1",
        frame: 7,
      } as Partial<Annotation>),
      seg,
      registry,
    );
    expect(onFrame).toMatchObject({
      extent: [{ label: "liver", value: 40, unit: "px2" }],
      frame: 7,
    });
    // Without the volume's geometry, the mask has to be read.
    expect(
      maskExtent([{ value: 1, label: "liver", voxels: 4 }], "series", () => null),
    ).toBeUndefined();
    expect(maskExtent([{ value: 1, label: "liver" }], "asset", () => null)).toBeUndefined();
    expect(maskExtent([], "asset", () => null)).toEqual([]);
  });

  it("finds the known answer a mask is measured against", () => {
    const type = "ygg.segmentation.labelmap@1";
    const body = {
      mask: { asset: "0192f0f0-0000-7000-8000-000000000001", encoding: "nifti+gzip" },
      segments: [],
    };
    const rows = [
      opened("seg", type, body, { id: "k1", reference: true, frame: 2 } as Partial<Annotation>),
      opened("seg", type, body, {
        id: "k2",
        reference: true,
        frame: 2,
        modified: "2026-10-12T10:00:00Z",
      } as Partial<Annotation>),
      opened("seg", type, body, {
        id: "k3",
        reference: true,
        frame: 2,
        status: "draft",
        modified: "2026-10-13T10:00:00Z",
      } as Partial<Annotation>),
      opened("seg", type, body, { id: "r1", frame: 2 }),
    ];
    expect(knownAnswerOf(rows, "seg", "p1", 2)?.row.id).toBe("k2");
    expect(knownAnswerOf(rows, "seg", "p1")).toBeUndefined();
  });
});

describe("the human–AI input", () => {
  const rated = {
    ...manifest,
    tasks: [
      ...manifest.tasks,
      {
        id: "sure",
        name: "Sure",
        type: "ygg.classification.ordinal@1",
        level: "patient",
        confidenceOf: "grade",
        config: {
          scale: [
            { id: "c1", name: "1" },
            { id: "c2", name: "2" },
          ],
        },
      },
    ],
  } as unknown as Manifest;
  const tasks = statsTasks(rated, registry);
  const grade = tasks[0];
  const reading = opened("grade", "ygg.classification.ordinal@1", { level: "g2" });
  const proposal = opened("grade", "ygg.classification.ordinal@1", { level: "g2" }, {
    id: "a2",
    status: "proposal",
    provenance: { actor: { kind: "processor", id: "ai" }, method: "automatic" },
  } as Partial<Annotation>);
  const taken = opened("grade", "ygg.classification.ordinal@1", { level: "g1" }, {
    id: "a3",
    provenance: { actor: { kind: "user", id: "u2" }, method: "manual", derivedFrom: ["a2"] },
  } as Partial<Annotation>);
  const counted = [reading, proposal, taken].map((entry) => ({
    opened: entry,
    opinion: statsOpinion(entry, grade, registry) as NonNullable<ReturnType<typeof statsOpinion>>,
  }));

  it("leaves confidence tasks out of the tasks and reads each rating with its reading", () => {
    expect(tasks.map((task) => task.id)).not.toContain("sure");
    const rating = opened("sure", "ygg.classification.ordinal@1", { level: "c2" }, {
      id: "a4",
    } as Partial<Annotation>);
    expect(confidenceRatings(rated, registry, [reading, rating], counted)).toEqual({
      levels: [{ task: "grade", levels: ["c1", "c2"] }],
      confidence: [{ task: "grade", reading: "a1", reader: "u1", level: "c2", rank: 1 }],
    });
  });

  it("finds the readings made from a processor's proposal, and whether they changed it", () => {
    expect(adoptions(tasks, counted, registry, new Map())).toEqual([
      {
        task: "grade",
        target: "p1",
        reader: "u2",
        processor: "processor:ai",
        date: Date.parse("2026-10-11T10:00:00Z"),
        same: false,
      },
    ]);
  });
});

describe("extents and comparisons the types declare", () => {
  const labels = { labels: [{ id: "les", name: "Lesion", color: "#E5484D" }] };
  const typed = {
    manifestVersion: 1,
    modalities: [{ id: "ct", plugin: "ygg.volume@1" }],
    tasks: [
      { id: "pt", name: "Pt", type: "ygg.geometry.point@1", level: "series", config: labels },
      { id: "len", name: "Len", type: "ygg.geometry.line@1", level: "series", config: labels },
      { id: "poly", name: "Poly", type: "ygg.geometry.polygon@1", level: "series", config: labels },
      {
        id: "phase",
        name: "Phase",
        type: "ygg.temporal.interval@1",
        level: "series",
        config: { labels: [{ id: "cut", name: "Cut", color: "#0091FF" }] },
      },
    ],
  } as unknown as Manifest;
  const [pt, len, poly, phase] = statsTasks(typed, registry);
  const shape = (
    task: string,
    type: string,
    geometry: object,
    body: object,
    reader = "u1",
  ): OpenedAnnotation => {
    const item = opened(task, type, body, {
      target: { kind: "series", id: "x1" },
      seriesId: "x1",
      provenance: { actor: { kind: "user", id: reader }, method: "manual" },
    } as Partial<Annotation>);
    return { ...item, payload: { body, selector: { space: "pixel", geometry } } } as never;
  };

  it("compares points by distance, areas by overlap, and lines not at all", () => {
    expect([pt?.kind, len?.kind, poly?.kind, phase?.kind]).toEqual([
      "distance",
      "none",
      "shape",
      "overlap",
    ]);
    expect([pt?.extent, len?.extent, poly?.extent, phase?.extent]).toEqual([
      undefined,
      "length",
      "area",
      "duration",
    ]);
  });

  it("measures a shape stored without measurements, and keeps the stored ones", () => {
    const line = {
      type: "LineString",
      coordinates: [
        [0, 0],
        [3, 4],
      ],
    };
    const config = { config: labels };
    expect(
      statsOpinion(
        shape("len", "ygg.geometry.line@1", line, { label: "les" }),
        len,
        registry,
        config,
      )?.extent,
    ).toEqual([{ label: "les", value: 5, unit: "px" }]);
    expect(
      statsOpinion(
        shape("len", "ygg.geometry.line@1", line, {
          label: "les",
          measurements: { scale: "spacing", length: { value: 2.5, unit: "mm" } },
        }),
        len,
        registry,
        config,
      )?.extent,
    ).toEqual([{ label: "les", value: 2.5, unit: "mm" }]);
  });

  it("counts no keyframe marking its track out of view", () => {
    const point = { type: "Point", coordinates: [3, 4] };
    const item = shape("pt", "ygg.geometry.point@1", point, { label: "les" });
    const config = { config: labels };
    expect(statsOpinion(item, pt, registry, config)?.shape).toBeDefined();
    const out = { ...item, payload: { ...item.payload, outside: true } } as OpenedAnnotation;
    expect(statsOpinion(out, pt, registry, config)).toBeUndefined();
  });

  it("compares intervals from their bodies and points from their selectors", () => {
    const interval = (start: number, end: number) => ({
      label: "cut",
      start,
      end,
      startTime: start / 10,
      endTime: end / 10,
    });
    const phases = [
      shape("phase", "ygg.temporal.interval@1", {}, { intervals: [interval(0, 9)] }, "u1"),
      shape("phase", "ygg.temporal.interval@1", {}, { intervals: [interval(5, 14)] }, "u2"),
    ];
    const points = [
      shape(
        "pt",
        "ygg.geometry.point@1",
        { type: "Point", coordinates: [0, 0] },
        { label: "les" },
        "u1",
      ),
      shape(
        "pt",
        "ygg.geometry.point@1",
        { type: "Point", coordinates: [3, 4] },
        { label: "les" },
        "u2",
      ),
    ];
    const tasks = statsTasks(typed, registry);
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const configs = new Map(typed.tasks.map((task) => [task.id, task.config ?? {}]));
    const counted = [...phases, ...points].flatMap((item) => {
      const task = byId.get(item.row.task.split("@")[0] ?? "");
      const opinion = statsOpinion(item, task, registry, {
        config: configs.get(task?.id ?? ""),
      });
      return opinion ? [{ opened: item, opinion }] : [];
    });
    expect(counted).toHaveLength(4);
    expect(counted[0]?.opinion).toMatchObject({
      labels: ["cut"],
      extent: [{ label: "cut", value: 10, unit: "frames" }],
    });
    expect(pairComparisons(tasks, counted, registry, configs, () => null)).toEqual([
      {
        task: "phase",
        target: "x1",
        a: "u1",
        b: "u2",
        overlaps: [{ label: "cut", a: 10, b: 10, both: 5 }],
      },
      {
        task: "pt",
        target: "x1",
        a: "u1",
        b: "u2",
        distances: [{ label: "les", distance: 5, unit: "px", a: 1, b: 1 }],
      },
    ]);
  });

  it("reads a series' scanner, pixel spacing and slice thickness", () => {
    expect(
      acquisitionOf({
        kind: "series",
        header: {
          Manufacturer: "ACME",
          ManufacturerModelName: "Scan 9",
          PixelSpacing: [0.7, 0.7],
          SliceThickness: "1.25",
        },
      }),
    ).toEqual({ scanner: "ACME Scan 9", spacing: 0.7, thickness: 1.25 });
    expect(
      acquisitionOf({
        kind: "series",
        geometry: {
          dimensions: [10, 10, 5],
          spacing: [0.5, 0.5, 3],
          origin: [0, 0, 0],
          direction: [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
          ],
        },
      } as never),
    ).toEqual({ spacing: 0.5, thickness: 3 });
    expect(acquisitionOf({ kind: "series" })).toEqual({});
  });
});

describe("a snapshot's dataset", () => {
  it("keeps the patients, studies and series the snapshot names", () => {
    const rows = {
      patients: [
        { id: "p1", site: "mo" },
        { id: "p2", site: "mo" },
      ],
      studies: [
        { id: "s1", patient: "p1", site: "mo" },
        { id: "s2", patient: "p2", site: "mo" },
      ],
      series: [
        { id: "x1", study: "s1", patient: "p1", site: "mo", modality: "ct", images: 3 },
        { id: "x2", study: "s2", patient: "p2", site: "mo", modality: "ct", images: 4 },
      ],
    };
    const kept = snapshotRows(rows, new Set(["p1", "s1", "x1", "asset"]));
    expect(kept.patients.map((r) => r.id)).toEqual(["p1"]);
    expect(kept.studies.map((r) => r.id)).toEqual(["s1"]);
    expect(kept.series.map((r) => r.id)).toEqual(["x1"]);
  });
});

describe("the final corrections", () => {
  it("keep each place's latest submitted correction", () => {
    const body = { value: "g1" };
    const type = "ygg.classification.ordinal@1";
    const rows = [
      opened("grade", type, body, { id: "c1", correction: true }),
      opened("grade", type, body, {
        id: "c2",
        correction: true,
        modified: "2026-10-12T10:00:00Z",
      }),
      // A draft, a deleted one, a reading and another frame's are no final correction here.
      opened("grade", type, body, {
        id: "c3",
        correction: true,
        status: "draft",
        modified: "2026-10-13T10:00:00Z",
      }),
      opened("grade", type, body, {
        id: "c4",
        correction: true,
        deletedAt: "2026-10-13T10:00:00Z",
        modified: "2026-10-13T10:00:00Z",
      }),
      opened("grade", type, body, { id: "r1", modified: "2026-10-14T10:00:00Z" }),
      opened("grade", type, body, { id: "f1", correction: true, frame: 3 }),
    ];
    const found = finalCorrections(rows);
    expect(found.get(correctionPlace("grade", "p1"))?.row.id).toBe("c2");
    expect(found.get(correctionPlace("grade", "p1", 3))?.row.id).toBe("f1");
    expect(found.size).toBe(2);
    // The statistics read it under the reader key `correction`, and no reader's opinion.
    const input = statsInput(manifest, registry, rows, {
      patients: new Map(),
      studies: new Map(),
      series: new Map(),
    } as never);
    expect(input.corrections?.map((o) => [o.id, o.reader])).toEqual([
      ["c2", CORRECTION],
      ["f1", CORRECTION],
    ]);
    expect(input.opinions.map((o) => o.id)).toEqual(["r1"]);
  });
});

describe("second readings of hidden repeat items", () => {
  it("are read under their readers' keys apart, and count in no other figure", () => {
    const type = "ygg.classification.ordinal@1";
    const rated = {
      ...manifest,
      tasks: [
        ...manifest.tasks,
        {
          id: "sure",
          name: "Sure",
          type,
          level: "patient",
          confidenceOf: "grade",
          config: {
            scale: [
              { id: "c1", name: "1" },
              { id: "c2", name: "2" },
            ],
          },
        },
      ],
    } as unknown as Manifest;
    const rows = [
      opened("grade", type, { level: "g1" }, { id: "r1" }),
      opened("grade", type, { level: "g2" }, { id: "s1", reading: 2 }),
      // A draft and a deleted second reading are no second reading here.
      opened("grade", type, { level: "g2" }, { id: "s2", reading: 2, status: "draft" }),
      opened(
        "grade",
        type,
        { level: "g1" },
        {
          id: "s3",
          reading: 2,
          deletedAt: "2026-10-13T10:00:00Z",
          provenance: { actor: { kind: "user", id: "u2" }, method: "manual" },
        },
      ),
      // The rating asked again with the second reading rates no first reading.
      opened("sure", type, { level: "c1" }, { id: "k1" }),
      opened("sure", type, { level: "c1" }, { id: "k2", reading: 2 }),
    ];
    const input = statsInput(rated, registry, rows, {
      patients: new Map(),
      studies: new Map(),
      series: new Map(),
    } as never);
    expect(input.opinions.map((o) => o.id)).toEqual(["r1"]);
    expect(input.research?.repeats?.map((o) => [o.id, o.reader, o.value])).toEqual([
      ["s1", "u1", "g2"],
    ]);
    expect(input.research?.confidence?.map((c) => [c.reading, c.level])).toEqual([["r1", "c1"]]);
  });
});
