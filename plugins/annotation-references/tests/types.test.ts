import { validatePayload } from "@yggdrasil/plugin-api";
import { describe, expect, test } from "vitest";
import {
  attachmentFile,
  mediaTypeAccepted,
  mediaTypeOf,
  ontologyTerm,
  relationLink,
  safeFileName,
  sizeParts,
} from "../src/index.ts";
import { parseTerms } from "../src/ontology.tsx";

const SNOMED = "http://snomed.info/sct";
const terms = {
  terms: [
    { id: "nodule", name: "Nodule", code: { system: SNOMED, code: "786838002" } },
    { id: "mass", name: "Mass", code: { system: "http://radlex.org", code: "RID3874" } },
  ],
} as const;

const A = "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d77";
const B = "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d78";
const C = "0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d79";

describe("ontology terms", () => {
  test("bodies name known terms, one unless the task allows several", () => {
    const config = { ...terms, terms: [...terms.terms] } as Parameters<
      NonNullable<typeof ontologyTerm.validate>
    >[1];
    expect(ontologyTerm.validate?.({ terms: ["nodule"] }, config)).toEqual([]);
    expect(ontologyTerm.validate?.({ terms: ["other"] }, config)).toEqual([
      { pointer: "/terms/0", code: "unknown-term" },
    ]);
    expect(ontologyTerm.validate?.({ terms: ["nodule", "mass"] }, config)).toEqual([
      { pointer: "/terms", code: "too-many" },
    ]);
    expect(
      ontologyTerm.validate?.({ terms: ["nodule", "mass"] }, { ...config, multiple: true }),
    ).toEqual([]);
    const payload = validatePayload(ontologyTerm, { body: { terms: ["nodule"] } }, config);
    expect(payload.ok).toBe(true);
  });

  test("references, show-if values and consensus", () => {
    const config = terms as unknown as Parameters<NonNullable<typeof ontologyTerm.consensus>>[2];
    expect(ontologyTerm.references?.defined(config)).toEqual(["nodule", "mass"]);
    expect(ontologyTerm.references?.used({ terms: ["mass"] })).toEqual(["mass"]);
    expect(ontologyTerm.conditionValue?.({ terms: ["mass"] })).toEqual(["mass"]);
    const bodies = [{ terms: ["mass"] }, { terms: ["mass"] }, { terms: ["nodule"] }] as const;
    expect(ontologyTerm.consensus?.(bodies as never, "majority-vote", config)).toEqual({
      terms: ["mass"],
    });
    expect(ontologyTerm.consensus?.(bodies as never, "median", config)).toBeUndefined();
    const several = [{ terms: ["mass", "nodule"] }, { terms: ["mass"] }] as const;
    expect(
      ontologyTerm.consensus?.(several as never, "majority-vote", { ...config, multiple: true }),
    ).toEqual({ terms: ["mass"] });
  });

  test("imports pasted lines as terms with IDs from their codes", () => {
    const { terms: imported, skipped } = parseTerms(
      `${SNOMED},786838002,Pulmonary nodule\nhttp://radlex.org\tRID3874\tMass\n\nbroken line\nlocal,786838002,Again`,
      new Set(["RID3874"]),
    );
    expect(skipped).toBe(1);
    expect(imported).toEqual([
      { id: "786838002", name: "Pulmonary nodule", code: { system: SNOMED, code: "786838002" } },
      { id: "RID3874-2", name: "Mass", code: { system: "http://radlex.org", code: "RID3874" } },
      { id: "786838002-2", name: "Again", code: { system: "local", code: "786838002" } },
    ]);
  });
});

describe("relations", () => {
  const config = {
    relations: [
      { id: "same", name: "Same lesion as", symmetric: true },
      { id: "grows", name: "Grows into" },
    ],
  } as unknown as Parameters<NonNullable<typeof relationLink.validate>>[1];

  test("links name known relations, two different annotations, and appear once", () => {
    const valid = {
      links: [
        { relation: "same", from: A, to: B },
        { relation: "grows", from: A, to: B },
        { relation: "grows", from: B, to: A },
      ],
    } as const;
    expect(relationLink.validate?.(valid as never, config)).toEqual([]);
    const invalid = {
      links: [
        { relation: "nope", from: A, to: B },
        { relation: "same", from: A, to: A },
        { relation: "same", from: A, to: C },
        { relation: "same", from: C, to: A },
      ],
    } as const;
    expect(relationLink.validate?.(invalid as never, config)).toEqual([
      { pointer: "/links/0/relation", code: "unknown-relation" },
      { pointer: "/links/1/to", code: "self-link" },
      { pointer: "/links/3", code: "duplicate-link" },
    ]);
    expect(relationLink.references?.used(valid as never)).toEqual(["same", "grows"]);
    expect(relationLink.levels).toEqual(["patient", "study"]);
  });
});

describe("attachments", () => {
  const file = { asset: A, name: "report.pdf", mediaType: "application/pdf", size: 10 };

  test("bodies name their files' assets, within the task's types and count", () => {
    expect(attachmentFile.assets?.({ files: [file, { ...file, asset: B }] })).toEqual([A, B]);
    expect(
      attachmentFile.validate?.({ files: [file] }, { mediaTypes: ["application/pdf"] }),
    ).toEqual([]);
    expect(
      attachmentFile.validate?.({ files: [file, file] }, { mediaTypes: ["image/*"], maxFiles: 1 }),
    ).toEqual([
      { pointer: "/files", code: "too-many" },
      { pointer: "/files/0/mediaType", code: "media-type" },
      { pointer: "/files/1", code: "duplicate-file" },
      { pointer: "/files/1/mediaType", code: "media-type" },
    ]);
  });

  test("media types, file names and sizes", () => {
    expect(mediaTypeOf({ type: "Application/PDF" })).toBe("application/pdf");
    expect(mediaTypeOf({ type: "" })).toBe("application/octet-stream");
    expect(mediaTypeOf({ type: "text/plain; charset=utf-8" })).toBe("text/plain");
    expect(mediaTypeAccepted("image/png", ["image/*"])).toBe(true);
    expect(mediaTypeAccepted("image/png", ["application/pdf"])).toBe(false);
    expect(mediaTypeAccepted("image/png", undefined)).toBe(true);
    expect(safeFileName("C:\\reports\\scan\u0001.pdf")).toBe("scan.pdf");
    expect(safeFileName("../../")).toBe("file");
    expect([...safeFileName("x".repeat(300))].length).toBe(255);
    expect(sizeParts(999)).toEqual({ value: 999, unit: "byte" });
    expect(sizeParts(48_213)).toEqual({ value: 48.213, unit: "kilobyte" });
    expect(sizeParts(3_500_000)).toEqual({ value: 3.5, unit: "megabyte" });
  });
});
