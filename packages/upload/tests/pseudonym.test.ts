import { describe, expect, it } from "vitest";
import {
  DEFAULT_PSEUDONYM_PATTERN,
  parsePattern,
  previewPseudonym,
  pseudonymGenerator,
  siteCode,
} from "../src/pseudonym.ts";

describe("parsePattern", () => {
  it("reads text, the site code and one counter", () => {
    expect(parsePattern("{site}-{n:4}")).toEqual([
      { kind: "site" },
      { kind: "text", text: "-" },
      { kind: "counter", width: 4 },
    ]);
    expect(parsePattern("P{n}")).toEqual([
      { kind: "text", text: "P" },
      { kind: "counter", width: 1 },
    ]);
  });

  it("refuses patterns without exactly one counter, unknown tokens and DICOM's delimiters", () => {
    expect(parsePattern("{site}")).toBe("counter");
    expect(parsePattern("{n}-{n}")).toBe("counter");
    expect(parsePattern("{name}-{n}")).toBe("token");
    expect(parsePattern("{n:0}")).toBe("token");
    expect(parsePattern("A}{n}")).toBe("token");
    expect(parsePattern("A^{n}")).toBe("characters");
    expect(parsePattern("A={n}")).toBe("characters");
    expect(parsePattern(" {n}")).toBe("characters");
    expect(parsePattern(`${"A".repeat(62)}{n}`)).toBe("length");
  });
});

describe("siteCode", () => {
  it("keeps Latin letters and digits, upper case, without accents, at most 16", () => {
    expect(siteCode("Modena")).toBe("MODENA");
    expect(siteCode("Hôpital Saint-Éloi 2")).toBe("HOPITALSAINTELOI");
    expect(siteCode("Bari 2")).toBe("BARI2");
    expect(siteCode("東京")).toBe("SITE");
  });
});

describe("pseudonymGenerator", () => {
  it("continues after the highest counter of the site's pseudonyms, skipping those in use", () => {
    const next = pseudonymGenerator(DEFAULT_PSEUDONYM_PATTERN, "Modena", [
      "MODENA-0002",
      "MODENA-0007",
      "BARI-0040",
      "MODENA-0008x",
      "free text",
    ]);
    expect(next?.()).toBe("MODENA-0008");
    expect(next?.()).toBe("MODENA-0009");
  });

  it("counts past the padding and skips a pseudonym in use", () => {
    const next = pseudonymGenerator("P{n:2}", "Modena", ["P99", "P100x"]);
    expect(next?.()).toBe("P100");
    const skip = pseudonymGenerator("P{n}", "x", ["P1", "P3"]);
    expect([skip?.(), skip?.()]).toEqual(["P4", "P5"]);
  });

  it("is undefined for a refused pattern", () => {
    expect(pseudonymGenerator("{site}", "Modena", [])).toBeUndefined();
  });

  it("previews the first pseudonym", () => {
    expect(previewPseudonym(DEFAULT_PSEUDONYM_PATTERN, "Modena")).toBe("MODENA-0001");
  });
});
