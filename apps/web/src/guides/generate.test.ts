// @vitest-environment node
// Snapshots of the tours generated from the starter templates, as readers see them in English:
// a change to a template, a plugin or the generator shows up here for review.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Manifest } from "@yggdrasil/specs";
import { createIntl } from "react-intl";
import { describe, expect, it } from "vitest";
import { locale, messages } from "../i18n/index.ts";
import { registry } from "../plugins.ts";
import { projectRoleStep, taskSteps, uploadTour, workspaceTour } from "./generate.ts";
import { resolveTour, tourText } from "./resolve.ts";

const intl = createIntl({ locale, messages });
const templatesDir = path.resolve(import.meta.dirname, "../../../../specs/templates");
const templates = readdirSync(templatesDir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => ({
    name: file.replace(/\.json$/, ""),
    manifest: JSON.parse(readFileSync(path.join(templatesDir, file), "utf8")) as Manifest,
  }));

const options = {
  registry,
  text: (value: unknown) => (typeof value === "string" ? value : ""),
  list: (items: readonly string[]) => intl.formatList(items, { type: "conjunction" }),
};

/** A tour as text: one line per step, `anchor (within) | title | paragraphs`. */
function readable(tour: Parameters<typeof resolveTour>[1]): string[] {
  return resolveTour(intl, tour).map((step) =>
    [
      step.within ? `${step.anchor} (in ${step.within})` : step.anchor,
      ...(step.title ? [step.title] : []),
      ...step.body,
    ].join(" | "),
  );
}

/** `manifest` with a required and an optional region task on its point task (`landmarks`). */
function withRegionTasks(manifest: Manifest): Manifest {
  return {
    ...manifest,
    tasks: [
      ...manifest.tasks,
      {
        id: "visibility",
        name: "Visibility",
        type: "ygg.classification.single@1",
        level: "region",
        regionOf: "landmarks",
        required: true,
        config: {
          options: [
            { id: "clear", name: "Clear" },
            { id: "faint", name: "Faint" },
          ],
        },
      },
      {
        id: "note",
        name: "Note",
        type: "ygg.value.text@1",
        level: "region",
        regionOf: "landmarks",
      },
    ] as Manifest["tasks"],
  };
}

describe.each(templates)("the $name template", ({ name, manifest }) => {
  it("generates the workspace tour", () => {
    expect(readable(workspaceTour({ ...options, manifest }))).toMatchSnapshot(`workspace ${name}`);
  });

  it("generates the upload tour", () => {
    expect(readable(uploadTour({ ...options, manifest }))).toMatchSnapshot(`upload ${name}`);
  });
});

describe("generated tours", () => {
  const brain = templates.find((t) => t.name === "brain-tumour-mri")?.manifest as Manifest;

  it("say what the spec's example says, in the project's words", () => {
    const lines = readable(workspaceTour({ ...options, manifest: brain }));
    expect(lines).toContain(
      "labelmap-label-core (in task-tumor-seg) | Tumour segmentation | Segment Necrotic core with the brush (B). | Segment on T1c and FLAIR. Edema is the FLAIR hyperintensity outside the enhancing rim. | Required before the section can be submitted.",
    );
    expect(lines).toContain(
      "task-grade | Grade | Click an option, or press 1 to 2. | Required before the section can be submitted.",
    );
  });

  it("follow the tasks on screen, and give a tool's key to the first task it arms", () => {
    const point = { id: "a", name: "A", type: "ygg.geometry.point@1", level: "series" as const };
    const tasks = [
      { ...point, config: { labels: [{ id: "x", name: "X", color: "#E5484D" }] } },
      {
        ...point,
        id: "b",
        name: "B",
        config: { labels: [{ id: "y", name: "Y", color: "#0091FF" }] },
      },
    ];
    const manifest = { ...brain, tasks } as Manifest;
    const lines = readable(workspaceTour({ ...options, manifest, tasks: [tasks[1] as never] }));
    expect(lines.filter((line) => line.startsWith("shape-label"))).toEqual([
      "shape-label-y (in task-b) | B | Pick Y, then click the image (P).",
    ]);
    const both = readable(workspaceTour({ ...options, manifest }));
    expect(both.filter((line) => line.startsWith("shape-label"))).toEqual([
      "shape-label-x (in task-a) | A | Pick X, then click the image (P).",
      "shape-label-y (in task-b) | B | Pick Y, then click the image.",
    ]);
  });

  it("tell the region tasks of a shape task with it, once, after its labels", () => {
    const dental = templates.find((t) => t.name === "dental-cbct")?.manifest as Manifest;
    const manifest = withRegionTasks(dental);
    const lines = readable(workspaceTour({ ...options, manifest }));
    const at = lines.findIndex((line) => line.startsWith("task-landmarks |"));
    expect(lines[at]).toBe(
      "task-landmarks | Mental foramina: region tasks | Each shape or mask of Mental foramina has its own answers: select one, and answer Visibility and Note under it. | A dot marks a shape still missing a required answer. Next item counts them as open work.",
    );
    expect(lines[at - 1]).toMatch(/^shape-label-foramen-right/);
    // The region tasks have no step of their own, and the on-screen tasks give the same step.
    expect(lines.some((line) => /task-(visibility|note)\b/.test(line))).toBe(false);
    const onScreen = manifest.tasks.filter((task) => task.level !== "region");
    expect(readable(workspaceTour({ ...options, manifest, tasks: onScreen }))).toEqual(lines);
    // A manifest without region tasks has no such step.
    expect(readable(workspaceTour({ ...options, manifest: dental })).join("\n")).not.toMatch(
      /region tasks/,
    );
  });

  it("tell 2D labelmap tasks as masks shown on the image, and keep the brush keys for volumes", () => {
    const seg = brain.tasks.find((task) => task.id === "tumor-seg");
    if (!seg) throw new Error("no labelmap task");
    const image = { ...seg, id: "lesion", name: "Lesion", level: "asset" as const };
    const manifest = { ...brain, tasks: [image, ...brain.tasks] } as Manifest;
    const lines = readable(workspaceTour({ ...options, manifest }));
    expect(lines).toContain(
      "labelmap-task (in task-lesion) | Lesion | Masks of this task lie on one image each and show over it in the viewer; their labels are listed here. | Required before the section can be submitted.",
    );
    expect(lines.some((line) => line.includes("in task-lesion") && /brush/.test(line))).toBe(false);
    // The volume task still gets the brush key, though the image task comes first.
    expect(lines).toContain(
      "labelmap-label-core (in task-tumor-seg) | Tumour segmentation | Segment Necrotic core with the brush (B). | Segment on T1c and FLAIR. Edema is the FLAIR hyperintensity outside the enhancing rim. | Required before the section can be submitted.",
    );
  });

  it("tell viewers they only read, and leave out submitting and the queue", () => {
    const lines = readable(workspaceTour({ ...options, manifest: brain, canWrite: false }));
    expect(lines.some((line) => line.includes("not change them"))).toBe(true);
    expect(lines.some((line) => line.startsWith("submit-tasks"))).toBe(false);
    expect(lines.some((line) => line.startsWith("next-item"))).toBe(false);
  });

  it("survive configs a type cannot read, as drafts have", () => {
    const task = { id: "t", name: "T", type: "ygg.geometry.box@1", level: "series" as const };
    expect(taskSteps(task as never, { ...options, manifest: brain })).toEqual([]);
  });

  it("start the project page with the reader's role", () => {
    expect(tourText(intl, projectRoleStep("annotator").body[0])).toBe(
      "As an annotator you answer the project's tasks in the workspace.",
    );
    expect(tourText(intl, projectRoleStep(undefined).body[0])).toBe("Your role in this project.");
  });
});
