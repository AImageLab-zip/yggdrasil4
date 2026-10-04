import { describe, expect, it } from "vitest";
import { registry } from "../plugins.ts";
import { hasChanges, manifestDiff } from "./diff.ts";
import { editManifest } from "./manifest.ts";
import { type Draft, readDraft } from "./model.ts";
import { removedReferences, usesProblems } from "./orphans.ts";
import { STARTER_TEMPLATES } from "./templates.ts";

const brain = STARTER_TEMPLATES.find((t) => t.id === "brain-tumour-mri")?.text ?? "";

/** The brain template's next version after `change`. */
const next = (change: (draft: Draft) => void) =>
  editManifest(brain, (manifest) => {
    const draft = manifest as unknown as Draft;
    draft.manifestVersion = 2;
    change(draft);
  });

function labelsOf(draft: Draft, index: number): { id: string; name: string }[] {
  const config = draft.tasks[index]?.config as { labels: { id: string; name: string }[] };
  return config.labels;
}

describe("manifestDiff", () => {
  it("finds nothing but the version in an untouched draft", () => {
    const draft = next(() => undefined);
    expect(hasChanges(brain, draft)).toBe(false);
    expect(manifestDiff(brain, draft)).toEqual({
      modalities: [],
      tasks: [],
      other: [],
      reordered: [],
    });
  });

  it("lists tasks, entries and config items added, removed and changed", () => {
    const draft = next((d) => {
      const labels = labelsOf(d, 0);
      labels.splice(1, 1); // edema
      labels[0] = { ...labels[0], name: "Core" } as { id: string; name: string };
      labels.push({ id: "cyst", name: "Cyst", color: "#30A46C" } as { id: string; name: string });
      d.tasks.splice(1, 1); // grade
      d.tasks.push({ id: "notes", name: "Notes", type: "ygg.value.text@1", level: "patient" });
      d.modalities.push({ id: "ct", plugin: "ygg.volume@1", name: "CT" });
      const sequences = d.modalities[0]?.sequences ?? [];
      sequences.pop();
      d.guides = {};
    });
    expect(hasChanges(brain, draft)).toBe(true);
    const diff = manifestDiff(brain, draft);
    expect(diff.modalities).toEqual([
      { id: "mri", name: "Brain MRI", change: "changed" },
      { id: "ct", name: "CT", change: "added" },
    ]);
    expect(diff.tasks).toEqual([
      {
        id: "tumor-seg",
        name: "Tumour segmentation",
        change: "changed",
        items: [
          { id: "core", name: "Core", change: "changed" },
          { id: "cyst", name: "Cyst", change: "added" },
          { id: "edema", name: "Edema", change: "removed" },
        ],
      },
      { id: "notes", name: "Notes", change: "added", items: [] },
      { id: "grade", name: "Grade", change: "removed", items: [] },
    ]);
    expect(diff.other).toEqual(["guides"]);
  });

  it("reports a new order of the same tasks", () => {
    const draft = next((d) => d.tasks.reverse());
    expect(manifestDiff(brain, draft)).toMatchObject({ tasks: [], reordered: ["tasks"] });
  });
});

describe("removedReferences", () => {
  it("lists the options, levels and labels removed from tasks kept with the same type", () => {
    const draft = next((d) => {
      d.tasks.reverse(); // the draft's indexes are reported
      const labels = labelsOf(d, 1);
      labels.splice(0, 2); // core, edema
      labels.push({ id: "cyst", name: "Cyst", color: "#30A46C" } as { id: string; name: string });
    });
    expect(removedReferences(brain, draft, registry)).toEqual([
      {
        taskId: "tumor-seg",
        index: 1,
        type: "ygg.segmentation.labelmap@1",
        ids: ["core", "edema"],
      },
    ]);
  });

  it("leaves removed and retyped tasks to the server", () => {
    const draft = next((d) => {
      d.tasks.splice(0, 1);
      const grade = d.tasks[0];
      if (grade) grade.type = "ygg.classification.multi@1";
      if (grade?.config) grade.config = { options: [{ id: "x", name: "X" }] };
    });
    expect(removedReferences(brain, draft, registry)).toEqual([]);
  });

  it("turns counted uses into problems on the task's config", () => {
    const removal = { taskId: "grade", index: 1, type: "ygg.classification.single@1", ids: ["a"] };
    expect(
      usesProblems([{ removal, counts: new Map([["a", 3]]), unreadable: 2 }]).map((p) => [
        p.pointer,
        p.code,
        p.source,
        p.uses,
      ]),
    ).toEqual([
      ["/tasks/1/config", "orphan", "uses", { id: "a", count: 3 }],
      ["/tasks/1/config", "orphan", "uses", { count: 2 }],
    ]);
  });
});

it("reads drafts with the model's defaults", () => {
  expect(readDraft(next(() => undefined)).tasks).toHaveLength(2);
});
