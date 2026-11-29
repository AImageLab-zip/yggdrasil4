import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkManifest,
  editManifest,
  emptyManifest,
  parseManifest,
  stepOf,
  withdrawnTask,
} from "./manifest.ts";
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
      "surgical-phase-recognition",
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

describe("withdrawn built-in types", () => {
  // Relation links were withdrawn (contracts 1.31.0): a project that published such a task keeps it.
  const links = {
    id: "links",
    name: "Same lesion",
    type: "ygg.relation.link@1",
    level: "patient",
    config: { relations: [{ id: "same", name: "Same lesion as" }] },
  };
  const withTasks = (version: number, extra: Record<string, unknown>[]) =>
    editManifest(template("forms-only"), (m) => {
      m.manifestVersion = version;
      m.tasks = [...(m.tasks as unknown[]), ...extra];
    });
  const published = withTasks(1, [links]);
  const next = { latestVersion: 1, epoch: 0 };
  const codes = (text: string, previous?: string) =>
    checkManifest(text, next, previous).map((p) => [p.code, p.pointer]);

  it("keep a task the published version had with the same type", () => {
    const kept = withTasks(2, [{ ...links, name: "Same lesion (kept)" }]);
    expect(codes(kept, published)).toEqual([]);
    // Without the published version, the type is unknown, as on a first version.
    expect(codes(kept)).toEqual([["unknown-plugin", "/tasks/3/type"]]);
  });

  it("refuse a new task of the type, under another ID or retyped", () => {
    const added = withTasks(2, [links, { ...links, id: "links-2" }]);
    expect(codes(added, published)).toEqual([["unknown-plugin", "/tasks/4/type"]]);
    const retyped = editManifest(published, (m) => {
      m.manifestVersion = 2;
      const tasks = m.tasks as { id: string; type: string }[];
      m.tasks = tasks.map((t) => (t.id === "links" ? t : { ...t, type: links.type }));
    });
    expect(codes(retyped, published)).toEqual([
      ["unknown-plugin", "/tasks/0/type"],
      ["unknown-plugin", "/tasks/1/type"],
      ["unknown-plugin", "/tasks/2/type"],
    ]);
  });

  it("mark the kept task read-only", () => {
    expect(withdrawnTask(links, published)).toBe(true);
    expect(withdrawnTask({ ...links, id: "links-2" }, published)).toBe(false);
    expect(withdrawnTask(links, undefined)).toBe(false);
    // A type this app knows is never withdrawn.
    const grade = { id: "grade", type: "ygg.classification.single@1" };
    expect(withdrawnTask(grade, withTasks(1, [{ ...grade, name: "G", level: "patient" }]))).toBe(
      false,
    );
  });
});

describe("stepOf", () => {
  it("maps pointers to the step that edits them", () => {
    expect(stepOf("/settings/retentionMonths")).toBe("basics");
    expect(stepOf("/structure/timepoints/0/id")).toBe("structure");
    expect(stepOf("/modalities")).toBe("modalities");
    expect(stepOf("/tasks/3/config")).toBe("tasks");
    // Processors are the pipeline's (YGG1 1.14): a leftover manifest entry is the review's.
    expect(stepOf("/processors/0/outputs/0/task")).toBe("review");
    expect(stepOf("/guides/tasks/x")).toBe("guides");
    expect(stepOf("/manifestVersion")).toBe("review");
    expect(stepOf("")).toBe("review");
  });
});
