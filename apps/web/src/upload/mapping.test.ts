import { describe, expect, it } from "vitest";
import { MappingError, parseMapping, serializeMapping } from "./mapping.ts";

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof MappingError) return `${error.code}@${error.line}`;
    throw error;
  }
  return "no error";
}

describe("mapping file", () => {
  it("round-trips IDs with commas, quotes and spaces", () => {
    const mapping = new Map([
      ["MRN 001", "P-002"],
      ['Rossi, "Mario"', "P-001"],
      [" padded ", "P-003"],
    ]);
    const text = serializeMapping(mapping);
    expect(text.split("\r\n")[0]).toBe("real_id,pseudonym");
    expect(text.split("\r\n")[1]).toBe('"Rossi, ""Mario""",P-001');
    // Cells are trimmed on reading, so a padded ID reads back trimmed.
    expect(parseMapping(text)).toEqual(
      new Map([
        ['Rossi, "Mario"', "P-001"],
        ["MRN 001", "P-002"],
        ["padded", "P-003"],
      ]),
    );
  });

  it("reads a BOM, LF endings, blank lines and a header in any case", () => {
    const text = "﻿Real_ID,Pseudonym\n\nA,P-1\nB,P-2";
    expect(parseMapping(text)).toEqual(
      new Map([
        ["A", "P-1"],
        ["B", "P-2"],
      ]),
    );
  });

  it("refuses malformed or contradictory files", () => {
    expect(code(() => parseMapping(""))).toBe("header@1");
    expect(code(() => parseMapping("id,code\nA,P-1"))).toBe("header@1");
    expect(code(() => parseMapping("real_id,pseudonym\nA,P-1,x"))).toBe("columns@2");
    expect(code(() => parseMapping("real_id,pseudonym\nA,"))).toBe("empty@2");
    expect(code(() => parseMapping('real_id,pseudonym\n"A,P-1'))).toBe("quote@2");
    expect(code(() => parseMapping('real_id,pseudonym\nA"x,P-1'))).toBe("quote@2");
    expect(code(() => parseMapping("real_id,pseudonym\nA,P-1\nA,P-2"))).toBe("conflict@3");
    expect(parseMapping("real_id,pseudonym\nA,P-1\nA,P-1").size).toBe(1);
  });
});
