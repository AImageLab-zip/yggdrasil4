import { readPart10 } from "@yggdrasil/deid";
import type { IngestContext } from "@yggdrasil/plugin-api";
import { ctSeries, withoutPreamble } from "@yggdrasil/scripts/synthetic";
import type { ManifestModality } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { acceptRules, dicomModality } from "../src/accept.ts";
import { dicomLayout, IMPLICIT_LITTLE, wrapPart10 } from "../src/bare.ts";
import { createIngest, MAX_FILE_BYTES } from "../src/pipeline.ts";

// DICOM without the Part 10 preamble (WP-70): recognized by its first elements, wrapped as Part 10.

const [first, second, third] = ctSeries("Doe^Jane", {
  slices: 3,
  size: 8,
  modality: "MR",
  description: "AX T1",
  patientId: "MRN-9",
}).files as [Uint8Array, Uint8Array, Uint8Array];

/** The same file with an implicit VR little endian data set and no preamble or meta. */
function implicitBare(file: Uint8Array): Uint8Array {
  const dicom = readPart10(file);
  dicom.meta["00020010"] = { vr: "UI", Value: [IMPLICIT_LITTLE] };
  return withoutPreamble(new Uint8Array(dicom.write()), "bare");
}

const fromMeta = withoutPreamble(first, "meta");
const bare = withoutPreamble(second, "bare");
const implicit = implicitBare(third);

describe("dicomLayout", () => {
  it("tells Part 10, meta-first and bare data sets apart", () => {
    expect(dicomLayout(first)).toEqual({ kind: "part10" });
    expect(dicomLayout(fromMeta)).toEqual({ kind: "meta" });
    expect(dicomLayout(bare)).toEqual({ kind: "bare", explicit: true });
    expect(dicomLayout(implicit)).toEqual({ kind: "bare", explicit: false });
  });

  it("refuses bytes that only start like a group 0008 element", () => {
    const junk = new Uint8Array(256).map((_, i) => (i * 37) % 251);
    junk.set([0x08, 0x00, 0x05, 0x00]);
    expect(dicomLayout(junk)).toBeUndefined();
    expect(dicomLayout(new TextEncoder().encode("plain text, not DICOM at all"))).toBeUndefined();
    // Tags out of order.
    const swapped = bare.slice();
    swapped.set([0x08, 0x00, 0x60, 0x00]);
    expect(dicomLayout(swapped)).toBeUndefined();
  });

  it("reads Modality from every layout, so the accept rules route them", () => {
    const [rule] = acceptRules({ formats: ["dicom"], dicomModalities: ["MR"] });
    for (const file of [fromMeta, bare, implicit]) {
      expect(dicomModality(file)).toBe("MR");
      expect(rule?.matches({ name: "x", size: file.length, head: file })).toBe(true);
    }
    const [ct] = acceptRules({ formats: ["dicom"], dicomModalities: ["CT"] });
    expect(ct?.matches({ name: "x", size: bare.length, head: bare })).toBe(false);
    // A file named as DICOM goes to the plugin, which says it is not one.
    const text = new TextEncoder().encode("not DICOM");
    expect(rule?.matches({ name: "scan.dcm", size: text.length, head: text })).toBe(true);
    expect(rule?.matches({ name: "scan.txt", size: text.length, head: text })).toBe(false);
  });
});

describe("wrapPart10", () => {
  it("leaves Part 10 files alone and wraps the others into readable Part 10", () => {
    expect(wrapPart10(first)).toBe(first);
    for (const [file, source] of [
      [fromMeta, first],
      [bare, second],
      [implicit, third],
    ] as const) {
      const wrapped = wrapPart10(file);
      expect(new TextDecoder().decode(wrapped.subarray(128, 132))).toBe("DICM");
      const read = readPart10(wrapped);
      expect(read.dict["00080018"]?.Value).toEqual(readPart10(source).dict["00080018"]?.Value);
      expect(read.dict["7FE00010"]).toBeDefined();
    }
    expect(readPart10(wrapPart10(implicit)).meta["00020010"]?.Value).toEqual([IMPLICIT_LITTLE]);
    // A meta-first file keeps its own meta elements.
    expect(readPart10(wrapPart10(fromMeta)).meta["00020003"]?.Value).toEqual(
      readPart10(first).meta["00020003"]?.Value,
    );
  });

  it("throws on files that are not DICOM", () => {
    expect(() => wrapPart10(new Uint8Array(300))).toThrow("Not a DICOM file");
  });
});

const entry: ManifestModality = {
  id: "mri",
  plugin: "ygg.volume@1",
  name: "MRI",
  formats: ["dicom"],
};
const context: IngestContext = {
  entry,
  uidKey: new Uint8Array(32).fill(3),
  dateShiftDays: -5,
  pseudonym: "PSN-9",
};
const named = (name: string, bytes: Uint8Array) =>
  new File([bytes as Uint8Array<ArrayBuffer>], name);

describe("ingest of preamble-less DICOM", () => {
  it("groups them with Part 10 instances and prepares Part 10 output", async () => {
    const pipeline = createIngest({ formats: ["dicom"], dicomModalities: ["MR"] });
    const files = [named("a", fromMeta), named("b.dcm", bare), named("c", implicit)];
    await pipeline.open(files, ["a", "b.dcm", "c"]);
    const { series, rejected } = await pipeline.scan([entry]);
    expect(rejected).toEqual([]);
    expect(series).toHaveLength(1);
    const [scanned] = series;
    if (!scanned) throw new Error("no series");
    expect(scanned.assets).toEqual([[0], [1], [2]]);
    for (const index of [0, 1, 2]) {
      const prepared = await pipeline.prepare(scanned, index, context);
      const output = new Uint8Array(prepared.bytes);
      expect(new TextDecoder().decode(output.subarray(128, 132))).toBe("DICM");
      const dict = readPart10(output).dict;
      expect(dict["00100020"]?.Value).toEqual(["PSN-9"]);
      expect(new TextDecoder("latin1").decode(output)).not.toContain("MRN-9");
    }
  });

  it("refuses files named as DICOM that are not, and files too large to hold", async () => {
    const pipeline = createIngest({ formats: ["dicom"], dicomModalities: ["MR"] });
    const large = named("big.dcm", first);
    Object.defineProperty(large, "size", { value: MAX_FILE_BYTES + 1 });
    const files = [named("notes.dcm", new TextEncoder().encode("not DICOM")), large];
    await pipeline.open(files, ["notes.dcm", "big.dcm"]);
    const { series, rejected } = await pipeline.scan([entry]);
    expect(series).toEqual([]);
    expect(rejected).toEqual([
      { file: 0, code: "not-part10" },
      { file: 1, code: "too-large" },
    ]);
  });
});
