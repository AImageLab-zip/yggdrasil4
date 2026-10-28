import type { Manifest, Task } from "@yggdrasil/specs";
import { expect, it } from "vitest";
import type { PatientEntry, SeriesEntry, StudyEntry } from "../data/projectIndex.ts";
import { registry } from "../plugins.ts";
import { withRatings } from "./research.ts";
import {
  frameSlotsOf,
  hasAssetTasks,
  keyOf,
  pathOf,
  regionSlotsOf,
  sectionsOf,
  slotsOf,
} from "./tasks.ts";

const task = (id: string, level: Task["level"], modality?: string): Task => ({
  id,
  name: id,
  type: "ygg.classification.boolean@1",
  level,
  ...(modality && { modality }),
});

const manifest = {
  manifestVersion: 3,
  modalities: [],
  tasks: [
    task("grade", "patient"),
    task("quality", "study"),
    task("finding", "series", "ct"),
    task("mri-finding", "series", "mri"),
    task("diagnosis", "asset", "ct"),
    task("lesion-type", "region"),
    { ...task("extent", "series", "ct"), type: "ygg.geometry.box@1" },
    { ...task("kind", "region"), regionOf: "extent" },
    { ...task("margin", "region"), regionOf: "extent", required: true },
    { ...task("other", "region"), regionOf: "outline" },
  ],
} as unknown as Manifest;

const patient = { id: "p" } as PatientEntry;
const study = { id: "s" } as StudyEntry;
const ct = { id: "c", modality: "ct" } as SeriesEntry;

it("lists the tasks of each level on the open item's path, for the series' modality", () => {
  const ids = (item: Parameters<typeof sectionsOf>[2]) =>
    sectionsOf(manifest, registry, item).map((s) => [
      s.level,
      s.target.id,
      s.tasks.map((t) => t.id),
    ]);
  expect(ids({ patient })).toEqual([["patient", "p", ["grade"]]]);
  expect(ids({ patient, study, series: ct })).toEqual([
    ["patient", "p", ["grade"]],
    ["study", "s", ["quality"]],
    ["series", "c", ["finding", "extent"]],
  ]);
  // An image of the series adds its asset-level tasks; region tasks never show here.
  expect(ids({ patient, study, series: ct, assetId: "a" }).at(-1)).toEqual([
    "asset",
    "a",
    ["diagnosis"],
  ]);
  expect(hasAssetTasks(manifest, "ct")).toBe(true);
  expect(hasAssetTasks(manifest, "mri")).toBe(false);
  expect(pathOf({ patient, study, series: ct, assetId: "a" })).toEqual({
    patient: "p",
    study: "s",
    series: "c",
    asset: "a",
  });
  expect(pathOf({ patient, assetId: "a" }).asset).toBeUndefined();
});

it("leaves out a task of a withdrawn built-in type, and a section left without tasks", () => {
  const kept = {
    ...manifest,
    tasks: [
      ...manifest.tasks,
      { ...task("same-nodule", "patient"), type: "ygg.relation.link@1" },
      { ...task("rating", "study"), type: "org.example.rating@1" },
    ],
  };
  const ids = sectionsOf(kept, registry, { patient, study }).map((s) => s.tasks.map((t) => t.id));
  // A catalog plugin's type that did not load stays: it tells an admin to act.
  expect(ids).toEqual([["grade"], ["quality", "rating"]]);
  const only = {
    ...manifest,
    tasks: [{ ...task("same-nodule", "patient"), type: "ygg.relation.link@1" }],
  };
  expect(sectionsOf(only, registry, { patient })).toEqual([]);
});

it("refers to tasks under the manifest version on screen", () => {
  const sections = sectionsOf(manifest, registry, { patient, study, series: ct });
  expect(slotsOf(manifest, sections).map((slot) => slot.taskRef)).toEqual([
    "grade@3",
    "quality@3",
    "finding@3",
    "extent@3",
  ]);
});

it("lists the region tasks of the shape shown, under its section, and none otherwise", () => {
  const item = { patient, study, series: ct };
  const shape = { key: "extent|c|b1", taskId: "extent", id: "b1", targetId: "c" };
  const regions = (shown?: Parameters<typeof sectionsOf>[3]) =>
    sectionsOf(manifest, registry, item, shown).flatMap((section) =>
      (section.regions ?? []).map((region) => [
        section.level,
        region.parent.id,
        region.target,
        region.tasks.map((t) => t.id),
      ]),
    );
  expect(regions()).toEqual([]);
  expect(regions([])).toEqual([]);
  expect(regions([shape])).toEqual([
    ["series", "b1", { kind: "annotation", id: "b1" }, ["kind", "margin"]],
  ]);
  // A shape of another target, or of a task without region tasks, adds nothing.
  expect(regions([{ ...shape, targetId: "elsewhere" }])).toEqual([]);
  expect(regions([{ ...shape, taskId: "finding" }])).toEqual([]);
});

it("gives every shape of the reader's a slot per region task", () => {
  const parents = [
    { key: "k1", taskId: "extent", id: "b1", targetId: "c" },
    { key: "k2", taskId: "extent", id: "b2", targetId: "c" },
  ];
  expect(
    regionSlotsOf(manifest, parents).map((slot) => [
      slot.taskRef,
      slot.target.kind,
      slot.target.id,
    ]),
  ).toEqual([
    ["kind@3", "annotation", "b1"],
    ["margin@3", "annotation", "b1"],
    ["kind@3", "annotation", "b2"],
    ["margin@3", "annotation", "b2"],
  ]);
  expect(regionSlotsOf(manifest, parents, (t) => t.id !== "kind")).toHaveLength(2);
});

it("gives a video's frames' masks one slot per frame, the one on screen first", () => {
  const mask = { ...task("tools", "asset", "scope"), type: "ygg.segmentation.labelmap@1" };
  const video = { manifestVersion: 3, modalities: [], tasks: [mask] } as unknown as Manifest;
  const section = (frame: number | null) => ({
    level: "asset" as const,
    target: { kind: "asset" as const, id: "v" },
    tasks: [mask],
    frames: new Map([["tools", frame]]),
  });
  const selectorOf = (_: Task, frame?: number) =>
    frame === undefined ? undefined : { space: "pixel" as const, frame };
  expect(keyOf(section(4), mask)).toBe("tools|v#4");
  expect(keyOf(section(null), mask)).toBe("tools|v#none");
  expect(slotsOf(video, [section(null)], () => false, selectorOf)).toEqual([]);
  expect(slotsOf(video, [section(4)], () => false, selectorOf)).toEqual([
    {
      taskId: "tools",
      taskRef: "tools@3",
      type: "ygg.segmentation.labelmap@1",
      target: { kind: "asset", id: "v" },
      selector: { space: "pixel", frame: 4 },
      frame: 4,
    },
  ]);
  const refs = [0, 4, 0].map((frame) => ({ taskId: "tools", targetId: "v", frame }));
  const infos = frameSlotsOf(video, [section(null)], refs, selectorOf);
  expect(infos.map((info) => info.frame)).toEqual([0, 4]);
  // Other targets' and other tasks' frames are not this section's.
  expect(
    frameSlotsOf(video, [section(1)], [{ taskId: "tools", targetId: "w", frame: 2 }], selectorOf),
  ).toEqual([]);
});

it("shows a second reading's repeated tasks of its target alone, in slots of their own", () => {
  const repeated = {
    ...manifest,
    tasks: [
      ...manifest.tasks.map((each) =>
        each.id === "finding" ? { ...each, required: true, repeat: { percent: 10 } } : each,
      ),
      { ...task("finding-confidence", "series", "ct"), confidenceOf: "finding" },
      { ...task("extent-confidence", "series", "ct"), confidenceOf: "extent" },
    ],
  } as Manifest;
  const item = {
    patient,
    study,
    series: ct,
    // A task without `repeat` named in the address is not read again.
    repeat: { target: "c", tasks: ["finding", "extent", "extent-confidence"] },
  };
  const sections = sectionsOf(repeated, registry, item);
  // The confidence task rating a repeated task is asked again with it.
  expect(sections.map((s) => [s.target.id, s.tasks.map((t) => t.id)])).toEqual([
    ["c", ["finding", "finding-confidence"]],
  ]);
  expect(withRatings(repeated, { target: "c", tasks: ["finding"] }).tasks).toEqual([
    "finding",
    "finding-confidence",
  ]);
  const [section] = sections;
  const finding = section?.tasks[0];
  if (!section || !finding) throw new Error("no section");
  expect(keyOf(section, finding)).toBe("finding|c~2");
  expect(slotsOf(repeated, sections)).toEqual([
    expect.objectContaining({ taskId: "finding", target: { kind: "series", id: "c" }, reading: 2 }),
    expect.objectContaining({ taskId: "finding-confidence", reading: 2 }),
  ]);
  // Elsewhere, the first reading's slot.
  const [, , series] = sectionsOf(repeated, registry, { patient, study, series: ct });
  expect(series && keyOf(series, finding)).toBe("finding|c");
});
