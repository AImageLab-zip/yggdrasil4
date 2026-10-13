import { describe, expect, it } from "vitest";
import { itemGuidelines } from "../src/index.ts";

type Config = {
  labels: { id: string; name: string; color: string; guideline?: string }[];
  other?: number;
};

describe("itemGuidelines", () => {
  const guidelines = itemGuidelines<Config>("labels");
  const config: Config = {
    labels: [
      { id: "core", name: "Core", color: "#E5484D", guideline: "Necrosis." },
      { id: "edema", name: "Edema", color: "#0091FF" },
    ],
    other: 1,
  };

  it("lists items in config order with their guidelines and colours", () => {
    expect(guidelines.items(config)).toEqual([
      { id: "core", name: "Core", color: "#E5484D", guideline: "Necrosis." },
      { id: "edema", name: "Edema", color: "#0091FF" },
    ]);
    expect(guidelines.items({} as Config)).toEqual([]);
  });

  it("sets and removes one item's guideline, leaving the rest of the config alone", () => {
    const set = guidelines.withGuideline(config, "edema", "FLAIR hyperintensity.");
    expect(set.labels[1]).toEqual({
      id: "edema",
      name: "Edema",
      color: "#0091FF",
      guideline: "FLAIR hyperintensity.",
    });
    expect(set.other).toBe(1);
    const removed = guidelines.withGuideline(set, "core", undefined);
    expect(removed.labels[0]).toEqual({ id: "core", name: "Core", color: "#E5484D" });
    expect(config.labels[0]?.guideline).toBe("Necrosis.");
  });

  it("sets and removes one item's example images (WP-94)", () => {
    const example = { asset: "01a135a8-f194-718d-a801-c51a8162bd5f" };
    const set = guidelines.withExamples(config, "core", [example]);
    expect(guidelines.items(set)[0]?.examples).toEqual([example]);
    expect(set.labels[1]).toEqual(config.labels[1]);
    const removed = guidelines.withExamples(set, "core", []);
    expect(removed.labels[0]).toEqual(config.labels[0]);
    expect(guidelines.items(removed)[0]).not.toHaveProperty("examples");
  });
});
