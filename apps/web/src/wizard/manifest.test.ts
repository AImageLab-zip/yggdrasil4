import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkManifest, editManifest, emptyManifest, parseManifest, stepOf } from "./manifest.ts";
import { STARTER_TEMPLATES } from "./templates.ts";

const context = { latestVersion: 0, epoch: 0 };
const template = (id: string) => {
  const found = STARTER_TEMPLATES.find((t) => t.id === id);
  if (!found) throw new Error(`no template ${id}`);
  return found.text;
};

describe("starter templates", () => {
  it("are the exact bytes of specs/templates, and pass the client checks", () => {
    expect(STARTER_TEMPLATES.map((t) => t.id)).toEqual([
      "brain-tumour-mri",
      "dental-cbct",
      "dermatology-photo",
      "forms-only",
    ]);
    for (const { id, text } of STARTER_TEMPLATES) {
      // Vitest runs in apps/web.
      const file = path.resolve("../../specs/templates", `${id}.json`);
      expect(text).toBe(readFileSync(file, "utf8"));
      expect(checkManifest(text, context)).toEqual([]);
    }
  });
});

describe("editManifest", () => {
  it("writes canonical text with members in schema order", () => {
    const text = editManifest(template("forms-only"), (manifest) => {
      manifest.settings = { retentionMonths: 24 };
    });
    expect(text.endsWith("}\n")).toBe(true);
    expect(Object.keys(parseManifest(text) ?? {})).toEqual([
      "manifestVersion",
      "settings",
      "modalities",
      "structure",
      "tasks",
    ]);
    expect(text).toContain(
      '{\n  "manifestVersion": 1,\n  "settings": {\n    "retentionMonths": 24',
    );
  });

  it("starts an unparsable draft from an empty object", () => {
    expect(parseManifest(editManifest("{oops", (m) => Object.assign(m, { tasks: [] })))).toEqual({
      tasks: [],
    });
  });
});

describe("checkManifest", () => {
  it("reports text that is not JSON", () => {
    expect(checkManifest("{", context).map((p) => [p.source, p.code, p.pointer])).toEqual([
      ["json", "json", ""],
    ]);
  });

  it("reports schema problems with the member they concern", () => {
    const problems = checkManifest(emptyManifest(1), context);
    expect(problems.map((p) => [p.source, p.code, p.pointer])).toEqual([
      ["schema", "minItems", "/modalities"],
    ]);
    const extra = editManifest(template("forms-only"), (m) => Object.assign(m, { colour: "red" }));
    expect(checkManifest(extra, context).map((p) => [p.code, p.pointer])).toEqual([
      ["additionalProperties", "/colour"],
    ]);
  });

  it("runs the manifest rules on schema-valid drafts", () => {
    const text = template("brain-tumour-mri");
    expect(checkManifest(text, { latestVersion: 1, epoch: 0 })).toMatchObject([
      { source: "rule", code: "version", pointer: "/manifestVersion" },
    ]);
  });
});

describe("stepOf", () => {
  it("maps pointers to the step that edits them", () => {
    expect(stepOf("/settings/retentionMonths")).toBe("basics");
    expect(stepOf("/structure/timepoints/0/id")).toBe("structure");
    expect(stepOf("/modalities")).toBe("modalities");
    expect(stepOf("/tasks/3/config")).toBe("tasks");
    expect(stepOf("/processors/0/outputs/0/task")).toBe("processors");
    expect(stepOf("/guides/tasks/x")).toBe("guides");
    expect(stepOf("/manifestVersion")).toBe("review");
    expect(stepOf("")).toBe("review");
  });
});
