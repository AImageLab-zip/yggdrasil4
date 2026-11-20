import { describe, expect, it } from "vitest";
import { hasChanges, manifestDiff, settingChanges } from "./diff.ts";
import { editManifest } from "./manifest.ts";
import { type Draft, readDraft } from "./model.ts";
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

it("reads drafts with the model's defaults", () => {
  expect(readDraft(next(() => undefined)).tasks).toHaveLength(2);
});

describe("setting changes", () => {
  it("lists each setting that differs, with both values", () => {
    const before = JSON.stringify({ manifestVersion: 1, settings: { retentionMonths: 120 } });
    const after = JSON.stringify({
      manifestVersion: 2,
      settings: { retentionMonths: 96, submission: "explicit" },
    });
    expect(settingChanges(before, after)).toEqual([
      { key: "retentionMonths", before: 120, after: 96 },
      { key: "submission", before: undefined, after: "explicit" },
    ]);
    expect(settingChanges(before, before)).toEqual([]);
  });
});
