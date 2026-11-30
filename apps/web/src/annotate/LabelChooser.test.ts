import { describe, expect, it } from "vitest";
import { MANY_LABELS, quickLabels, rememberLabel } from "./LabelChooser.tsx";

const labels = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `l${index}`, color: "#000000" }));

describe("quickLabels", () => {
  it("keeps every label of a short list, in order", () => {
    const short = labels(MANY_LABELS);
    expect(quickLabels("short", short)).toEqual(short);
  });

  it("gives a long list's labels used last only, three at most", () => {
    const long = labels(77);
    expect(quickLabels("long", long)).toEqual([]);
    rememberLabel("long", "l40");
    rememberLabel("long", "l70");
    rememberLabel("long", "l40");
    expect(quickLabels("long", long).map(({ id }) => id)).toEqual(["l40", "l70"]);
    rememberLabel("long", "l1");
    rememberLabel("long", "l2");
    expect(quickLabels("long", long).map(({ id }) => id)).toEqual(["l2", "l1", "l40"]);
  });

  it("forgets a recent label the task no longer has", () => {
    rememberLabel("gone", "l99");
    expect(quickLabels("gone", labels(20))).toEqual([]);
  });
});
