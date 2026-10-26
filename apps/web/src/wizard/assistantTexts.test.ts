import { describe, expect, it } from "vitest";
import type { ToolUse } from "../assistant/assistant.tsx";
import { applyTexts, textsMessage, textTargets } from "./assistantTexts.ts";
import { parseManifest } from "./manifest.ts";
import { STARTER_TEMPLATES } from "./templates.ts";

const brain = STARTER_TEMPLATES.find((t) => t.id === "brain-tumour-mri")?.text ?? "";
const write = (texts: unknown[]): ToolUse => ({
  type: "tool-use",
  id: "w",
  name: "write_texts",
  input: { texts },
});

describe("guidelines", () => {
  it("target what has none, and leave written guidelines alone", () => {
    const pointers = textTargets(brain, "guidelines").map((target) => target.pointer);
    expect(pointers).toContain("/tasks/0/config/labels/1/guideline");
    expect(pointers).toContain("/structure/clinicalForm/1/config/options/0/guideline");
    expect(pointers).toContain("/guides/tasks/grade");
    // The template has a guideline for the segmentation task.
    expect(pointers).not.toContain("/guides/tasks/tumor-seg");
  });

  it("apply to the targets only, creating the task's guideline", () => {
    const targets = textTargets(brain, "guidelines");
    const applied = applyTexts(
      brain,
      targets,
      write([
        { pointer: "/tasks/0/config/labels/1/guideline", text: "  Vasogenic oedema on FLAIR. " },
        { pointer: "/guides/tasks/grade", text: "Grade from the report." },
        { pointer: "/guides/tasks/tumor-seg", text: "Overwritten?" },
        { pointer: "/tasks/0/name", text: "Renamed?" },
        { pointer: "/tasks/1/config/options/0/guideline", text: "" },
        { pointer: "/tasks/1/config/options/1/guideline", text: "x".repeat(20001) },
      ]),
    );
    expect(applied?.written.map((w) => w.pointer)).toEqual([
      "/tasks/0/config/labels/1/guideline",
      "/guides/tasks/grade",
    ]);
    expect(applied?.written[0]?.name).toBe("Tumour segmentation › Edema");
    const manifest = parseManifest(applied?.text ?? "") as {
      tasks: { name: string; config: { labels: { guideline?: string }[] } }[];
      guides: { tasks: Record<string, string> };
    };
    expect(manifest.tasks[0]?.config.labels[1]?.guideline).toBe("Vasogenic oedema on FLAIR.");
    expect(manifest.tasks[0]?.name).toBe("Tumour segmentation");
    expect(manifest.guides.tasks.grade).toBe("Grade from the report.");
    expect(manifest.guides.tasks["tumor-seg"]).not.toBe("Overwritten?");
  });

  it("send the draft with the fields", () => {
    const targets = textTargets(brain, "guidelines");
    const text = (textsMessage(brain, "guidelines", targets).content[0] as { text: string }).text;
    expect(text).toContain('"manifestVersion"');
    expect(text).toContain('guideline of label "Edema" in task "Tumour segmentation"');
  });
});

describe("translations", () => {
  it("target plaintext names and guidelines, never the ethics reference or encrypted text", () => {
    const manifest = JSON.parse(brain) as Record<string, unknown> & {
      settings: Record<string, unknown>;
      tasks: { name: unknown }[];
    };
    manifest.settings.ethicsReference = "CE 12/2026";
    if (manifest.tasks[1]) manifest.tasks[1].name = { enc: "AAAA", id: "x", epoch: 1 };
    const targets = textTargets(JSON.stringify(manifest), "translate");
    const pointers = targets.map((target) => target.pointer);
    expect(pointers).toContain("/modalities/0/name");
    expect(pointers).toContain("/modalities/0/sequences/1/name");
    expect(pointers).toContain("/tasks/0/config/labels/0/name");
    expect(pointers).toContain("/guides/tasks/tumor-seg");
    expect(pointers).not.toContain("/settings/ethicsReference");
    expect(pointers).not.toContain("/tasks/1/name");
    expect(targets.find((t) => t.pointer === "/tasks/0/name")?.max).toBe(200);
  });

  it("send the texts only", () => {
    const targets = textTargets(brain, "translate");
    const text = (textsMessage(brain, "translate", targets).content[0] as { text: string }).text;
    expect(text).not.toContain('"manifestVersion"');
    expect(text).toContain('/tasks/0/name (name, at most 200 characters): "Tumour segmentation"');
  });

  it("refuse names past their length", () => {
    const targets = textTargets(brain, "translate");
    const applied = applyTexts(
      brain,
      targets,
      write([
        { pointer: "/tasks/0/name", text: "n".repeat(201) },
        { pointer: "/tasks/1/name", text: "Grado" },
      ]),
    );
    expect(applied?.written).toEqual([
      { pointer: "/tasks/1/name", current: "Grade", text: "Grado" },
    ]);
  });
});
