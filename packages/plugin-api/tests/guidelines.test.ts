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
});
