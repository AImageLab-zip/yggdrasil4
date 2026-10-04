import type { Manifest, Task } from "@yggdrasil/specs";
import { expect, it } from "vitest";
import type { PatientEntry, SeriesEntry, StudyEntry } from "../data/projectIndex.ts";
import { hasAssetTasks, pathOf, sectionsOf, slotsOf } from "./tasks.ts";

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
  ],
} as unknown as Manifest;

const patient = { id: "p" } as PatientEntry;
const study = { id: "s" } as StudyEntry;
const ct = { id: "c", modality: "ct" } as SeriesEntry;

it("lists the tasks of each level on the open item's path, for the series' modality", () => {
  const ids = (item: Parameters<typeof sectionsOf>[1]) =>
    sectionsOf(manifest, item).map((s) => [s.level, s.target.id, s.tasks.map((t) => t.id)]);
  expect(ids({ patient })).toEqual([["patient", "p", ["grade"]]]);
  expect(ids({ patient, study, series: ct })).toEqual([
    ["patient", "p", ["grade"]],
    ["study", "s", ["quality"]],
    ["series", "c", ["finding"]],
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

it("refers to tasks under the manifest version on screen", () => {
  const sections = sectionsOf(manifest, { patient, study, series: ct });
  expect(slotsOf(manifest, sections).map((slot) => slot.taskRef)).toEqual([
    "grade@3",
    "quality@3",
    "finding@3",
  ]);
});
