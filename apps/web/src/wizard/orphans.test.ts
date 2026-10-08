import { describe, expect, it } from "vitest";
import type { PatientEntry, ProjectIndex, UnreadableRow } from "../data/projectIndex.ts";
import { registry } from "../plugins.ts";
import { editManifest } from "./manifest.ts";
import type { Draft } from "./model.ts";
import { countFormUses, type Removal, removedReferences, usesProblems } from "./orphans.ts";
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

/** An index of patients with these clinical form values, and `unreadable` patient rows. */
function indexOf(
  forms: readonly Record<string, unknown>[],
  unreadable = 0,
): Pick<ProjectIndex, "patients" | "unreadable"> {
  const patients = new Map<string, PatientEntry>();
  forms.forEach((form, i) => {
    patients.set(`p${i}`, {
      id: `p${i}`,
      meta: { kind: "patient", pseudonym: `P-${i}`, form },
    } as unknown as PatientEntry);
  });
  const rows = new Map<string, UnreadableRow>();
  for (let i = 0; i < unreadable; i++) {
    rows.set(`u${i}`, { kind: "patient", id: `u${i}`, updatedAt: "", error: "malformed" });
  }
  rows.set("s0", { kind: "series", id: "s0", updatedAt: "", error: "malformed" });
  return { patients, unreadable: rows };
}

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

describe("countFormUses", () => {
  const items: Removal = {
    holder: "field",
    id: "idh",
    index: 1,
    type: "ygg.classification.single@1",
    kind: "items",
    ids: ["unknown", "mutant"],
  };

  it("counts the patients whose answers name removed options", () => {
    const index = indexOf(
      [
        { idh: { choice: "unknown" } },
        { idh: { choice: "unknown" }, age: { value: 40 } },
        { idh: { choice: "wildtype" } },
        { age: { value: 50 } },
      ],
      0,
    );
    expect(countFormUses(index, [items], registry)).toEqual([
      { removal: items, counts: new Map([["unknown", 2]]), total: 0, unreadable: 0 },
    ]);
  });

  it("counts answers that do not match the type, and unreadable patients, as unreadable", () => {
    const index = indexOf([{ idh: { choice: 3 } }, { idh: { choice: "wildtype" } }], 2);
    expect(countFormUses(index, [items], registry)).toEqual([
      { removal: items, counts: new Map(), total: 0, unreadable: 3 },
    ]);
  });

  it("counts any answer of a removed, retyped or unreadable field", () => {
    const whole: Removal = { ...items, id: "age", index: -1, kind: "whole", ids: [] };
    const unknown: Removal = {
      ...items,
      id: "acme",
      type: "acme.score@1",
      kind: "unknown",
      ids: [],
    };
    const index = indexOf([{ age: { value: 1 } }, { age: { value: 2 }, acme: { x: 1 } }, {}]);
    expect(countFormUses(index, [whole, unknown], registry)).toEqual([
      { removal: whole, counts: new Map(), total: 2, unreadable: 0 },
      { removal: unknown, counts: new Map(), total: 1, unreadable: 0 },
    ]);
  });

  it("passes removals nobody uses", () => {
    expect(countFormUses(indexOf([{ idh: { choice: "wildtype" } }]), [items], registry)).toEqual(
      [],
    );
  });
});

describe("usesProblems", () => {
  it("points at the task's config, the field's config or type, or the form", () => {
    const task: Removal = {
      holder: "task",
      id: "grade",
      index: 1,
      type: "ygg.classification.single@1",
      kind: "items",
      ids: ["a"],
    };
    const field: Removal = { ...task, holder: "field", id: "idh", index: 0 };
    const retyped: Removal = { ...field, kind: "whole", ids: [] };
    const removed: Removal = { ...retyped, id: "age", index: -1 };
    const unknown: Removal = { ...task, type: "acme.x@1", kind: "unknown", ids: [] };
    expect(
      usesProblems([
        { removal: task, counts: new Map([["a", 3]]), total: 0, unreadable: 2 },
        { removal: field, counts: new Map([["a", 1]]), total: 0, unreadable: 0 },
        { removal: retyped, counts: new Map(), total: 4, unreadable: 0 },
        { removal: removed, counts: new Map(), total: 5, unreadable: 1 },
        { removal: unknown, counts: new Map(), total: 6, unreadable: 0 },
      ]).map((p) => [p.pointer, p.code, p.source, p.uses]),
    ).toEqual([
      ["/tasks/1/config", "orphan", "uses", { holder: "task", kind: "items", id: "a", count: 3 }],
      ["/tasks/1/config", "orphan", "uses", { holder: "task", kind: "unreadable", count: 2 }],
      [
        "/structure/clinicalForm/0/config",
        "orphan",
        "uses",
        { holder: "field", kind: "items", id: "a", count: 1 },
      ],
      [
        "/structure/clinicalForm/0/type",
        "orphan",
        "uses",
        { holder: "field", kind: "whole", id: "idh", count: 4 },
      ],
      [
        "/structure/clinicalForm",
        "orphan",
        "uses",
        { holder: "field", kind: "whole", id: "age", count: 5 },
      ],
      [
        "/structure/clinicalForm",
        "orphan",
        "uses",
        { holder: "field", kind: "unreadable", count: 1 },
      ],
      [
        "/tasks/1/config",
        "orphan",
        "uses",
        { holder: "task", kind: "unknown", id: "grade", type: "acme.x@1", count: 6 },
      ],
    ]);
  });
});
