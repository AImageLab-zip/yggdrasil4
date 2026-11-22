import { describe, expect, it } from "vitest";
import { apportion, csvField, splitPatients, unitHash } from "./split.ts";

describe("the dataset split", () => {
  it("apportions by largest remainder", () => {
    expect(apportion(10, [70, 15, 15])).toEqual([7, 2, 1]);
    expect(apportion(3, [1, 1, 1])).toEqual([1, 1, 1]);
    expect(apportion(0, [70, 15, 15])).toEqual([0, 0, 0]);
    expect(apportion(5, [0, 0, 0])).toEqual([0, 0, 0]);
  });

  it("hashes stably into [0, 1)", () => {
    expect(unitHash("a")).toBe(unitHash("a"));
    expect(unitHash("a")).not.toBe(unitHash("b"));
    expect(unitHash("x")).toBeGreaterThanOrEqual(0);
    expect(unitHash("x")).toBeLessThan(1);
  });

  it("splits whole patients per site, the same way for the same seed", () => {
    const patients = [
      ...Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, site: "A" })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: `b${i}`, site: "B" })),
    ];
    const split = splitPatients(patients, [50, 25, 25], "1");
    expect(split.size).toBe(14);
    const count = (site: string, name: string) =>
      patients.filter((p) => p.site === site && split.get(p.id) === name).length;
    expect([count("A", "train"), count("A", "validation"), count("A", "test")]).toEqual([5, 3, 2]);
    expect([count("B", "train"), count("B", "validation"), count("B", "test")]).toEqual([2, 1, 1]);
    expect(splitPatients(patients, [50, 25, 25], "1")).toEqual(split);
    const other = splitPatients(patients, [50, 25, 25], "2");
    expect(patients.map((p) => other.get(p.id))).not.toEqual(patients.map((p) => split.get(p.id)));
  });

  it("quotes CSV fields only when needed", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField('a,"b"')).toBe('"a,""b"""');
    expect(csvField("=1+1")).toBe("'=1+1");
    expect(csvField(" @x")).toBe("' @x");
    expect(csvField("'quoted")).toBe("''quoted");
    expect(csvField('=HYPERLINK("a",B2)')).toBe('"\'=HYPERLINK(""a"",B2)"');
  });
});

describe("chart figures as CSV", () => {
  it("writes the header and a line per row, cells as shown", async () => {
    const { chartCsv } = await import("./charts.tsx");
    const csv = chartCsv(
      ["Label", "Items", "Share"],
      [{ key: "a", label: "=High", values: [2, 0.5], cells: ["2", "50%"] }],
    );
    expect(csv).toBe("Label,Items,Share\r\n'=High,2,50%\r\n");
  });
});
