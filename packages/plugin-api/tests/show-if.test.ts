import type { Condition, Target } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { type ConditionValue, evaluateCondition, ShowIf, type ShowIfItem } from "../src/index.ts";

describe("evaluateCondition", () => {
  const answers: Record<string, ConditionValue> = {
    diagnosis: "malignant",
    abcd: ["asymmetry", "colour"],
    smoker: true,
    age: 64,
  };
  const value = (ref: string) => answers[ref];
  const holds = (condition: Condition) => evaluateCondition(condition, value);

  it("compares single values with eq and in", () => {
    expect(holds({ op: "eq", ref: "diagnosis", value: "malignant" })).toBe(true);
    expect(holds({ op: "eq", ref: "diagnosis", value: "benign" })).toBe(false);
    expect(holds({ op: "eq", ref: "smoker", value: true })).toBe(true);
    expect(holds({ op: "eq", ref: "age", value: 64 })).toBe(true);
    expect(holds({ op: "eq", ref: "age", value: "64" })).toBe(false);
    expect(holds({ op: "in", ref: "diagnosis", values: ["benign", "malignant"] })).toBe(true);
    expect(holds({ op: "in", ref: "age", values: [1, 2] })).toBe(false);
  });

  it("matches a multiple choice when its selection contains a value", () => {
    expect(holds({ op: "eq", ref: "abcd", value: "colour" })).toBe(true);
    expect(holds({ op: "eq", ref: "abcd", value: "border" })).toBe(false);
    expect(holds({ op: "in", ref: "abcd", values: ["border", "asymmetry"] })).toBe(true);
    expect(holds({ op: "in", ref: "abcd", values: ["border", "diameter"] })).toBe(false);
  });

  it("is false for unanswered references, so not() of one is true", () => {
    expect(holds({ op: "eq", ref: "grade", value: "high" })).toBe(false);
    expect(holds({ op: "in", ref: "grade", values: ["high"] })).toBe(false);
    expect(holds({ op: "not", arg: { op: "eq", ref: "grade", value: "high" } })).toBe(true);
  });

  it("combines with and, or and not", () => {
    const yes: Condition = { op: "eq", ref: "smoker", value: true };
    const no: Condition = { op: "eq", ref: "smoker", value: false };
    expect(holds({ op: "and", args: [yes, yes] })).toBe(true);
    expect(holds({ op: "and", args: [yes, no] })).toBe(false);
    expect(holds({ op: "or", args: [no, yes] })).toBe(true);
    expect(holds({ op: "or", args: [no, no] })).toBe(false);
    expect(holds({ op: "not", arg: { op: "or", args: [no, no] } })).toBe(true);
  });
});

describe("ShowIf", () => {
  const tasks: ShowIfItem[] = [
    { id: "grade", level: "patient" },
    { id: "malignant", level: "series", required: true },
    {
      id: "gleason",
      level: "series",
      required: true,
      showIf: { op: "eq", ref: "malignant", value: true },
    },
    { id: "pattern", level: "series", showIf: { op: "eq", ref: "gleason", value: "high" } },
    { id: "hgg-only", level: "series", showIf: { op: "eq", ref: "grade", value: "HGG" } },
    { id: "per-image", level: "asset" },
    { id: "needs-image", level: "series", showIf: { op: "eq", ref: "per-image", value: true } },
    { id: "lesion", level: "series" },
    { id: "region", level: "region", showIf: { op: "eq", ref: "malignant", value: true } },
  ];
  const series = { patient: "p1", study: "s1", series: "r1" };

  /** Answers keyed by `task kind:id`. */
  const lookup =
    (answers: Record<string, ConditionValue>) =>
    (id: string, target: Target): ConditionValue | undefined =>
      answers[`${id} ${target.kind}:${target.id}`];

  it("reads answers on the same target", () => {
    const yes = new ShowIf(tasks, lookup({ "malignant series:r1": true }));
    expect(yes.visible("gleason", series)).toBe(true);
    expect(yes.visible("gleason", { ...series, series: "r2" })).toBe(false);
    expect(
      new ShowIf(tasks, lookup({ "malignant series:r1": false })).visible("gleason", series),
    ).toBe(false);
  });

  it("reads answers on the nearest ancestor at the referenced level", () => {
    const showIf = new ShowIf(tasks, lookup({ "grade patient:p1": "HGG" }));
    expect(showIf.visible("hgg-only", series)).toBe(true);
    // From an asset, the item's own level (series) picks its target.
    expect(showIf.visible("hgg-only", { ...series, asset: "a1" })).toBe(true);
    expect(showIf.visible("hgg-only", { ...series, patient: "p2" })).toBe(false);
  });

  it("never reads a level below the item's own target", () => {
    const showIf = new ShowIf(tasks, lookup({ "per-image asset:a1": true }));
    expect(showIf.visible("needs-image", { ...series, asset: "a1" })).toBe(false);
  });

  it("needs a path that reaches the item's level", () => {
    const showIf = new ShowIf(tasks, lookup({}));
    expect(showIf.visible("lesion", series)).toBe(true);
    expect(showIf.visible("lesion", { patient: "p1", study: "s1" })).toBe(false);
    expect(showIf.visible("unknown", series)).toBe(false);
  });

  it("evaluates region-level items against the annotation's ancestors", () => {
    const showIf = new ShowIf(tasks, lookup({ "malignant series:r1": true }));
    expect(showIf.visible("region", { ...series, annotation: "n1" })).toBe(true);
    expect(showIf.visible("region", series)).toBe(false);
  });

  it("does not require hidden items, and hiding cascades", () => {
    const answers = { "malignant series:r1": true, "gleason series:r1": "high" };
    const shown = new ShowIf(tasks, lookup(answers));
    expect(shown.required("gleason", series)).toBe(true);
    expect(shown.visible("pattern", series)).toBe(true);
    expect(shown.required("pattern", series)).toBe(false);

    // Gleason is hidden, so its kept answer no longer shows the pattern task.
    const hidden = new ShowIf(tasks, lookup({ ...answers, "malignant series:r1": false }));
    expect(hidden.required("gleason", series)).toBe(false);
    expect(hidden.visible("pattern", series)).toBe(false);
    expect(hidden.required("malignant", series)).toBe(true);
  });

  it("treats form fields as patient-level", () => {
    const fields: ShowIfItem[] = [
      { id: "smoker" },
      { id: "pack-years", required: true, showIf: { op: "eq", ref: "smoker", value: true } },
    ];
    const showIf = new ShowIf(fields, lookup({ "smoker patient:p1": true }));
    expect(showIf.required("pack-years", { patient: "p1" })).toBe(true);
    expect(showIf.required("pack-years", { patient: "p2" })).toBe(false);
  });

  it("survives a cycle without recursing forever", () => {
    const cyclic: ShowIfItem[] = [
      { id: "a", showIf: { op: "not", arg: { op: "eq", ref: "b", value: true } } },
      { id: "b", showIf: { op: "not", arg: { op: "eq", ref: "a", value: true } } },
    ];
    expect(new ShowIf(cyclic, lookup({})).visible("a", { patient: "p1" })).toBe(true);
  });
});
