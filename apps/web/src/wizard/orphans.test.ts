import { describe, expect, it } from "vitest";
import { registry } from "../plugins.ts";
import { editManifest } from "./manifest.ts";
import type { Draft } from "./model.ts";
import { removedReferences } from "./orphans.ts";
import { STARTER_TEMPLATES } from "./templates.ts";

const brain = STARTER_TEMPLATES.find((t) => t.id === "brain-tumour-mri")?.text ?? "";

/** The brain template's next version after `change`. */
const next = (change: (draft: Draft) => void, from = brain) =>
  editManifest(from, (manifest) => {
    const draft = manifest as unknown as Draft;
    draft.manifestVersion = 2;
    change(draft);
  });

function labelsOf(draft: Draft, index: number): { id: string; name: string }[] {
  const config = draft.tasks[index]?.config as { labels: { id: string; name: string }[] };
  return config.labels;
}

const formOf = (draft: Draft) => draft.structure?.clinicalForm ?? [];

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
        holder: "task",
        id: "tumor-seg",
        index: 1,
        type: "ygg.segmentation.labelmap@1",
        kind: "items",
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

  it("lists clinical form fields removed, retyped or losing options", () => {
    const draft = next((d) => {
      const form = formOf(d);
      const idh = form[1];
      const config = idh?.config as { options: { id: string }[] };
      config.options.splice(2, 1); // unknown
      form.reverse();
    });
    expect(removedReferences(brain, draft, registry)).toEqual([
      {
        holder: "field",
        id: "idh",
        index: 0,
        type: "ygg.classification.single@1",
        kind: "items",
        ids: ["unknown"],
      },
    ]);
    const removed = next((d) => {
      const form = formOf(d);
      form.splice(0, 1); // age
      const idh = form[0];
      if (idh) {
        idh.type = "ygg.classification.multi@1";
      }
    });
    expect(removedReferences(brain, removed, registry)).toEqual([
      {
        holder: "field",
        id: "idh",
        index: 0,
        type: "ygg.classification.single@1",
        kind: "whole",
        ids: [],
      },
      {
        holder: "field",
        id: "age",
        index: -1,
        type: "ygg.value.number@1",
        kind: "whole",
        ids: [],
      },
    ]);
  });

  it("blocks config changes of types this app cannot read, and only changes", () => {
    const foreign = next((d) => {
      d.tasks.push({
        id: "acme",
        name: "Acme",
        type: "acme.score@1",
        level: "patient",
        config: { grades: [{ id: "a" }, { id: "b" }] },
      });
      formOf(d).push({ id: "acme-field", name: "Acme", type: "acme.score@1", config: { x: 1 } });
    });
    // An unchanged config passes.
    const same = next((d) => {
      const task = d.tasks[2];
      if (task) task.config = { grades: [{ id: "a" }, { id: "b" }] };
    }, foreign);
    expect(removedReferences(foreign, same, registry)).toEqual([]);
    const changed = next((d) => {
      const task = d.tasks[2];
      if (task) task.config = { grades: [{ id: "a" }] };
      const field = formOf(d)[2];
      if (field) field.config = { x: 2 };
    }, foreign);
    expect(removedReferences(foreign, changed, registry)).toEqual([
      { holder: "task", id: "acme", index: 2, type: "acme.score@1", kind: "unknown", ids: [] },
      {
        holder: "field",
        id: "acme-field",
        index: 2,
        type: "acme.score@1",
        kind: "unknown",
        ids: [],
      },
    ]);
  });
});
