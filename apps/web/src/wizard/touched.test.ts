import { createIntl } from "react-intl";
import { describe, expect, it } from "vitest";
import { checkManifest, type DraftProblem, editManifest, emptyManifest } from "./manifest.ts";
import { describeLocation, describeProblem } from "./ProblemList.tsx";
import { STARTER_TEMPLATES } from "./templates.ts";
import { addTouches, editTouches, NOTHING_TOUCHED, shownProblems } from "./touched.ts";

const context = { latestVersion: 0, epoch: 0 };
const intl = createIntl({ locale: "en", messages: {} });
const forms = STARTER_TEMPLATES.find((t) => t.id === "forms-only")?.text ?? "";

const withTimepoint = (text: string, name: string) =>
  editManifest(text, (m) => {
    const structure = (m.structure ?? {}) as { timepoints?: { id: string; name: string }[] };
    structure.timepoints = [...(structure.timepoints ?? []), { id: `t${name.length}`, name }];
    m.structure = structure;
  });

describe("editTouches", () => {
  it("does not touch what an edit adds, only what it changes or removes", () => {
    const added = withTimepoint(forms, "");
    expect([...editTouches(forms, added)]).toEqual([]);
    const named = editManifest(added, (m) => {
      const structure = m.structure as { timepoints: { name: string }[] };
      const last = structure.timepoints.at(-1);
      if (last) last.name = "Baseline";
    });
    const index = (JSON.parse(named) as { structure: { timepoints: unknown[] } }).structure
      .timepoints.length;
    expect([...editTouches(added, named)]).toEqual([
      [`/structure/timepoints/${index - 1}/name`, true],
    ]);
    // Removing an item touches the list alone.
    expect([...editTouches(named, forms)]).toEqual([["/structure/timepoints", false]]);
  });
});

describe("shownProblems", () => {
  it("shows a new item's problems once it is edited or left, and everything at Review", () => {
    const added = withTimepoint(forms, "");
    const problems = checkManifest(added, context);
    const pointer = problems[0]?.pointer ?? "";
    expect(pointer).toMatch(/^\/structure\/timepoints\/[0-9]+\/name$/);
    expect(shownProblems(problems, NOTHING_TOUCHED, false)).toEqual([]);
    expect(shownProblems(problems, NOTHING_TOUCHED, true)).toEqual(problems);
    const item = pointer.replace(/\/name$/, "");
    expect(
      shownProblems(problems, addTouches(NOTHING_TOUCHED, new Map([[item, true]])), false),
    ).toHaveLength(1);
    // A shallow touch of the list shows only the list's own problems.
    const list = addTouches(NOTHING_TOUCHED, new Map([["/structure/timepoints", false]]));
    expect(shownProblems(problems, list, false)).toEqual([]);
  });

  it("always shows the server's refusals", () => {
    const refused: DraftProblem = { pointer: "/tasks/0", code: "x", source: "server", detail: "" };
    expect(shownProblems([refused], NOTHING_TOUCHED, false)).toEqual([refused]);
  });
});

describe("describeProblem", () => {
  const words = (text: string) =>
    checkManifest(text, context).map((p) => [
      describeLocation(intl, p.pointer),
      describeProblem(intl, p),
    ]);

  it("words schema problems in plain language, without pointers", () => {
    expect(words(emptyManifest(1))).toEqual([["Modalities", "Add at least one modality."]]);
    expect(words(withTimepoint(forms, ""))).toEqual([
      [expect.stringMatching(/^Timepoint [0-9]+$/), "Give this timepoint a name."],
    ]);
    const unknown = editManifest(forms, (m) => Object.assign(m, { colour: "red" }));
    expect(words(unknown)).toEqual([
      ["The whole manifest", "The manifest has no setting “colour” here; remove it."],
    ]);
    const retention = editManifest(forms, (m) =>
      Object.assign(m, { settings: { retentionMonths: 0 } }),
    );
    expect(words(retention)).toEqual([["Settings", "Use a number of at least 1."]]);
  });

  it("names nested items", () => {
    expect(describeLocation(intl, "/tasks/1/config/labels/0/name")).toBe("Task 2 › Label 1");
    expect(describeLocation(intl, "")).toBe("The whole manifest");
  });
});
