import type { Task } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import {
  closedShapeTask,
  labelsOnShapesByDefault,
  shapeCaption,
  showsLabelsOnShapes,
} from "./shapeLabels.ts";

const task = (type: string, config: Record<string, unknown> = {}) =>
  ({ id: "t", name: "T", type, level: "asset", modality: "photo", config }) as unknown as Task;

describe("shapeCaption", () => {
  it("shows code-like IDs as they are", () => {
    expect(shapeCaption("11", "Tooth 11")).toBe("11");
    expect(shapeCaption("48", "Lower right third molar")).toBe("48");
    expect(shapeCaption("L1", "First lumbar vertebra")).toBe("L1");
  });

  it("shows short names, else the shorter ID, else the name cut", () => {
    expect(shapeCaption("lesion", "Lesion")).toBe("Lesion");
    expect(shapeCaption("pc", "Posterior commissure")).toBe("pc");
    expect(shapeCaption("posterior-commissure-left", "Posterior commissure, left side")).toBe(
      "Posterior commi…",
    );
  });
});

describe("whether a task's shapes show their labels", () => {
  it("shows them on closed shapes unless the task's config turns them off", () => {
    const polygon = task("ygg.geometry.polygon@1", { labelsOnShapes: true });
    expect(closedShapeTask(polygon)).toBe(true);
    expect(labelsOnShapesByDefault(polygon)).toBe(true);
    // On by default for everyone (specs 1.70.0): absent is on, false is off.
    expect(labelsOnShapesByDefault(task("ygg.geometry.box@1"))).toBe(true);
    expect(labelsOnShapesByDefault(task("ygg.geometry.box@1", { labelsOnShapes: false }))).toBe(
      false,
    );
    expect(labelsOnShapesByDefault(task("ygg.geometry.line@1"))).toBe(false);
    expect(closedShapeTask(task("ygg.geometry.line@1"))).toBe(false);
    expect(labelsOnShapesByDefault(task("ygg.geometry.line@1", { labelsOnShapes: true }))).toBe(
      false,
    );
  });

  it("lets the reader's choice win, but never on open shapes", () => {
    const polygon = task("ygg.geometry.polygon@1", { labelsOnShapes: true });
    expect(showsLabelsOnShapes(polygon, null)).toBe(true);
    expect(showsLabelsOnShapes(polygon, false)).toBe(false);
    expect(showsLabelsOnShapes(task("ygg.geometry.ellipse@1"), true)).toBe(true);
    expect(showsLabelsOnShapes(task("ygg.geometry.ellipse@1"), null)).toBe(true);
    expect(showsLabelsOnShapes(task("ygg.geometry.angle@1"), true)).toBe(false);
  });
});
