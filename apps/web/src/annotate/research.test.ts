import { describe, expect, it } from "vitest";
import { assistOffered } from "./research.ts";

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
