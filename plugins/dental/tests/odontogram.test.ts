import { validatePayload } from "@yggdrasil/plugin-api";
import { describe, expect, test } from "vitest";
import {
  agreement,
  consensus,
  DEFAULT_CONFIG,
  differingTeeth,
  extentOf,
  fillUncharted,
  type OdontogramBody,
  type OdontogramConfig,
  overlaps,
  references,
  statusItem,
} from "../src/odontogram/model.ts";
import { chartRows, DECIDUOUS, PERMANENT, teethOf } from "../src/teeth.ts";
import { odontogram } from "./host.ts";

const body = (teeth: Record<string, string>) => ({ teeth }) as OdontogramBody;
const check = (data: unknown, config: OdontogramConfig = DEFAULT_CONFIG) =>
  validatePayload(odontogram, { body: data }, config);
const codes = (data: unknown, config?: OdontogramConfig) => {
  const result = check(data, config);
  return result.ok ? [] : result.problems.map((problem) => `${problem.pointer} ${problem.code}`);
};

describe("FDI teeth", () => {
  test("32 permanent and 20 deciduous teeth", () => {
    expect(PERMANENT).toHaveLength(32);
    expect(DECIDUOUS).toHaveLength(20);
    expect(PERMANENT).toContain("48");
    expect(DECIDUOUS).toContain("85");
    expect(teethOf("mixed")).toHaveLength(52);
  });

  test("rows read as a dentist faces the patient: their right on the left", () => {
    const [upper, lower] = chartRows("permanent");
    expect(upper?.right).toEqual(["18", "17", "16", "15", "14", "13", "12", "11"]);
    expect(upper?.left[0]).toBe("21");
    expect(lower?.right[0]).toBe("48");
    expect(lower?.left.at(-1)).toBe("38");
    expect(chartRows("mixed").map((row) => row.id)).toEqual([
      "upper",
      "upper-deciduous",
      "lower-deciduous",
      "lower",
    ]);
  });
});

describe("the odontogram's checks", () => {
  test("a chart of known teeth and statuses passes", () => {
    expect(check(body({ "11": "present", "36": "implant", "18": "missing" })).ok).toBe(true);
  });

  test("the body's schema: FDI numbers, known statuses, at least one tooth, nothing else", () => {
    expect(codes(body({ "19": "present" }))).toEqual(["/body/teeth/19 schema"]);
    expect(codes(body({ "11": "broken" }))).toEqual(["/body/teeth/11 schema"]);
    expect(codes(body({}))).toEqual(["/body/teeth schema"]);
    expect(codes({ teeth: { "11": "present" }, note: "x" })).toEqual(["/body/note schema"]);
  });

  test("checks against the task: dentition, allowed statuses, implants and retained teeth", () => {
    expect(codes(body({ "55": "present" }))).toEqual(["/body/teeth/55 tooth-not-in-dentition"]);
    const narrow = {
      dentition: "mixed",
      statuses: [statusItem("present"), statusItem("implant")],
    } as const;
    expect(codes(body({ "11": "crown" }), narrow)).toEqual(["/body/teeth/11 status-not-allowed"]);
    expect(codes(body({ "55": "implant" }), narrow)).toEqual([
      "/body/teeth/55 implant-on-deciduous",
    ]);
    expect(codes(body({ "11": "deciduous" }), { ...DEFAULT_CONFIG, dentition: "mixed" })).toEqual([
      "/body/teeth/11 retained-deciduous-on-permanent",
    ]);
  });

  test("the config's schema", () => {
    expect(odontogram.config.validate(DEFAULT_CONFIG).ok).toBe(true);
    expect(odontogram.config.validate({ dentition: "adult", statuses: [] }).ok).toBe(false);
    expect(
      odontogram.config.validate({
        dentition: "permanent",
        statuses: [statusItem("present"), statusItem("present")],
      }).ok,
    ).toBe(false);
    expect(
      odontogram.config.validate({
        dentition: "permanent",
        statuses: [
          {
            ...statusItem("missing"),
            guideline: "Extracted or agenetic",
            examples: [{ asset: "a1" }],
          },
        ],
      }).ok,
    ).toBe(true);
  });
});

describe("the odontogram's answers", () => {
  const a = body({ "11": "present", "18": "missing", "36": "implant" });
  const b = body({ "11": "present", "18": "missing", "36": "crown", "46": "missing" });
  const c = body({ "11": "present", "18": "present", "36": "implant" });

  test("show-if compares the statuses a chart holds", () => {
    expect(odontogram.conditionValue?.(a)).toEqual(["present", "missing", "implant"]);
  });

  test("per-tooth majority vote, ties and minorities left out", () => {
    expect(consensus([a, b, c], "majority-vote")).toEqual({
      teeth: { "18": "missing", "11": "present", "36": "implant" },
    });
    // 46: one of three charted it: "not charted" wins. Two readers tie on 36.
    expect(consensus([a, b], "majority-vote")).toEqual({
      teeth: { "18": "missing", "11": "present" },
    });
    expect(consensus([a], "median")).toBeUndefined();
  });

  test("agreement compares tooth:status pairs as a set", () => {
    expect(agreement.value(a)).toEqual(["18:missing", "11:present", "36:implant"]);
    const categories = agreement.categories({ ...DEFAULT_CONFIG, dentition: "mixed" });
    expect(categories.map((category) => category.id)).toContain("55:deciduous");
    expect(categories.map((category) => category.id)).not.toContain("55:implant");
    expect(categories.map((category) => category.id)).not.toContain("11:deciduous");
  });

  test("two readers compared per status; the teeth they differ on", () => {
    expect(overlaps(a, b)).toEqual([
      { label: "present", a: 1, b: 1, both: 1 },
      { label: "missing", a: 1, b: 2, both: 1 },
      { label: "implant", a: 1, b: 0, both: 0 },
      { label: "crown", a: 0, b: 1, both: 0 },
    ]);
    // Chart order: the lower row reads 48 to 41, then 31 to 38.
    expect(differingTeeth(a, b)).toEqual(["46", "36"]);
  });

  test("extent: how many teeth have each status", () => {
    expect(extentOf(b)).toEqual([
      { label: "present", value: 1, unit: "1" },
      { label: "missing", value: 2, unit: "1" },
      { label: "crown", value: 1, unit: "1" },
    ]);
  });

  test("references: statuses and teeth, renamed together", () => {
    expect(references.defined(DEFAULT_CONFIG)).toContain("implant");
    expect(references.defined(DEFAULT_CONFIG)).toContain("48");
    expect(references.used(a)).toEqual(["present", "missing", "implant", "18", "11", "36"]);
    expect(references.rename(a, new Map([["implant", "crown"]]))).toEqual(
      body({ "11": "present", "18": "missing", "36": "crown" }),
    );
  });

  test("on the panel, a digit sets the tooth the reader chose (plugin API 1.10.0)", () => {
    const keys = odontogram.numberKeys;
    // The key 3: implant.
    expect(keys?.pick(DEFAULT_CONFIG, a, 2, { item: "46" })).toEqual(
      body({ "11": "present", "18": "missing", "36": "implant", "46": "implant" }),
    );
    // A status the tooth cannot take changes nothing; a tooth outside the dentition, or none,
    // marks the uncharted teeth.
    const deciduous = { ...DEFAULT_CONFIG, dentition: "mixed" as const };
    expect(keys?.pick(deciduous, a, 2, { item: "55" })).toBe(a);
    expect(Object.keys(keys?.pick(DEFAULT_CONFIG, a, 0, { item: "55" })?.teeth ?? {})).toHaveLength(
      32,
    );
    expect(Object.keys(keys?.pick(DEFAULT_CONFIG, a, 0, {})?.teeth ?? {})).toHaveLength(32);
  });

  test("number keys mark the uncharted teeth", () => {
    const keys = odontogram.numberKeys;
    expect(keys?.count(DEFAULT_CONFIG)).toBe(7);
    const filled = keys?.pick(DEFAULT_CONFIG, a, 0);
    expect(Object.keys(filled?.teeth ?? {})).toHaveLength(32);
    expect(filled?.teeth["18"]).toBe("missing");
    // Implants fit no deciduous tooth: filling a mixed chart with them skips those.
    const mixed = fillUncharted(undefined, { ...DEFAULT_CONFIG, dentition: "mixed" }, "implant");
    expect(Object.keys(mixed?.teeth ?? {})).toHaveLength(32);
  });
});
