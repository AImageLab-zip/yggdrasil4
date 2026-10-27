import { describe, expect, it } from "vitest";
import type { OpenedAnnotation } from "./api.ts";
import { assistOffered, inReading } from "./research.ts";

const PROJECT = "0192f0c4-0000-7000-8000-000000000001";
const TARGETS = Array.from(
  { length: 8 },
  (_, i) => `0192f0c4-0000-7000-8000-${(i + 1).toString(16).padStart(12, "0")}`,
);

describe("assistOffered", () => {
  // The same vectors as apps/api/tests/test_research.py.
  it.each([
    [50, 7, [true, true, false, true, false, true, false, true]],
    [20, undefined, [false, false, false, false, true, false, false, false]],
  ] as const)("gives %i%% of the items help (seed %s)", async (percent, seed, arms) => {
    const task = {
      id: "finding",
      randomAssist: { percent, ...(seed !== undefined && { seed }) },
    };
    const found = await Promise.all(TARGETS.map((target) => assistOffered(PROJECT, task, target)));
    expect(found).toEqual(arms);
  });

  it("offers help everywhere unless it is randomised", async () => {
    expect(await assistOffered(PROJECT, { id: "finding" }, TARGETS[2] ?? "")).toBe(true);
  });
});

describe("inReading", () => {
  const row = (id: string, reader: string, reading?: 2, kind = "user", target = "c") =>
    ({
      row: {
        id,
        task: "finding@3",
        target: { kind: "series", id: target },
        provenance: { actor: { kind, id: reader }, method: "manual" },
        ...(reading && { reading }),
      },
    }) as unknown as OpenedAnnotation;
  const rows = [
    row("first", "me"),
    row("second", "me", 2),
    row("theirs", "other"),
    row("their-second", "other", 2),
    row("proposal", "sam", undefined, "processor"),
    row("elsewhere", "me", 2, "user", "d"),
  ];
  const ids = (list: readonly OpenedAnnotation[]) => list.map(({ row }) => row.id);

  it("leaves second readings out of every other view", () => {
    expect(ids(inReading(rows, undefined, "me"))).toEqual(["first", "theirs", "proposal"]);
  });

  it("shows only the reader's second reading and processors' annotations in one", () => {
    const repeat = { target: "c", tasks: ["finding"] };
    expect(ids(inReading(rows, repeat, "me"))).toEqual(["second", "proposal"]);
  });
});
