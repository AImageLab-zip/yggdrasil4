import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { type DeidError, deidentifyNrrd, nrrdDataFile } from "../src/index.ts";
import { ascii, concat, gzipFlags, gzipNamed, leaks, PLANTED, same } from "./files.ts";

/** 3×2×2 int16 voxels, little-endian. */
const voxels = new Uint8Array(24).map((_, i) => (i * 37) % 256);

const GEOMETRY = [
  "type: short",
  "dimension: 3",
  "space: left-posterior-superior",
  "sizes: 3 2 2",
  "space directions: (1.5,0,0) (0,1.5,0) (0,0,3)",
  "kinds: domain domain domain",
  "endian: little",
  "space origin: (-10,-20,30)",
];

const planted = [
  `# ${PLANTED}`,
  `content: ${PLANTED}`,
  `labels: "${PLANTED}" "" ""`,
  `PatientName:=${PLANTED}`,
  `DICOM_0010_0030:=19700101`,
];

const header = (lines: readonly string[]) => ascii(`${["NRRD0004", ...lines].join("\n")}\n`);

const expected = (encoding: string, data: Uint8Array) =>
  concat([
    header([...GEOMETRY.slice(0, 6), `encoding: ${encoding}`, ...GEOMETRY.slice(6)]),
    ascii("\n"),
    data,
  ]);

const PLANTED_CHANGES = [
  { field: "comment", action: "X" },
  { field: "content", action: "X" },
  { field: "labels", action: "X" },
  { field: "PatientName", action: "X" },
  { field: "DICOM_0010_0030", action: "X" },
];

function lines(encoding: string, extra: readonly string[] = []) {
  return [
    ...GEOMETRY.slice(0, 6),
    `encoding: ${encoding}`,
    ...extra,
    ...planted.slice(0, 2),
    ...GEOMETRY.slice(6),
    ...planted.slice(2),
  ];
}

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: DeidError) => error.code,
  );

describe("deidentifyNrrd", () => {
  it("keeps only geometry and encoding fields and the raw data of an attached NRRD", async () => {
    const file = concat([header(lines("raw")), ascii("\n"), voxels]);
    const result = await deidentifyNrrd(file);
    expect(leaks(file)).toBe(true);
    expect(leaks(result.bytes)).toBe(false);
    expect(same(result.bytes, expected("raw", voxels))).toBe(true);
    expect(result.changes).toEqual(PLANTED_CHANGES);
    expect(result.riskFlags).toEqual([]);
  });

  it("joins a detached header and its data file, dropping skipped bytes and the file's name", async () => {
    const nhdr = header(
      lines("raw", [`data file: ${PLANTED}.raw`, "line skip: 1", "byte skip: 4"]),
    );
    expect(nrrdDataFile(nhdr)).toBe(`${PLANTED}.raw`);
    const data = concat([ascii(`${PLANTED}\nSKIP`), voxels, ascii(PLANTED)]);
    const result = await deidentifyNrrd(nhdr, data);
    expect(leaks(result.bytes)).toBe(false);
    expect(same(result.bytes, expected("raw", voxels))).toBe(true);
    expect(result.changes).toEqual([
      { field: "data file", action: "X" },
      { field: "skipped data", action: "X" },
      { field: "trailing data", action: "X" },
      ...PLANTED_CHANGES,
    ]);
  });

  it("takes the data from the end with byte skip -1", async () => {
    const nhdr = header(lines("raw", ["datafile: scan.raw", "byteskip: -1"]));
    const result = await deidentifyNrrd(nhdr, concat([ascii(PLANTED), voxels]));
    expect(same(result.bytes, expected("raw", voxels))).toBe(true);
  });

  it("recompresses gzip data without the original file name, keeping the voxels", async () => {
    const gz = gzipNamed(voxels, `${PLANTED}.raw`);
    const file = concat([header(lines("gzip")), ascii("\r\n"), gz]);
    const result = await deidentifyNrrd(file);
    expect(leaks(result.bytes)).toBe(false);
    const prefix = expected("gzip", new Uint8Array());
    expect(same(result.bytes.subarray(0, prefix.length), prefix)).toBe(true);
    const data = result.bytes.subarray(prefix.length);
    expect(gzipFlags(data) & 0x1c).toBe(0);
    expect(same(gunzipSync(data), voxels)).toBe(true);
  });

  it("writes text data again value by value, a row of the first axis to a line", async () => {
    const text = ascii("0 37 74 111\t148 185 222 3 40 77 114 151\n");
    const result = await deidentifyNrrd(concat([header(lines("ascii")), ascii("\n"), text]));
    const rows = ascii("0 37 74\n111 148 185\n222 3 40\n77 114 151\n");
    expect(same(result.bytes, expected("ascii", rows))).toBe(true);
  });

  it("refuses unsupported or broken input", async () => {
    const attached = concat([header(lines("raw")), ascii("\n"), voxels]);
    const detached = header(lines("raw", ["data file: scan.raw"]));
    expect(await code(deidentifyNrrd(ascii("NRRD\n\n")))).toBe("format");
    expect(await code(deidentifyNrrd(attached, voxels))).toBe("format");
    expect(await code(deidentifyNrrd(detached))).toBe("format");
    expect(await code(deidentifyNrrd(detached, voxels.subarray(1)))).toBe("format");
    expect(await code(deidentifyNrrd(header(lines("raw", ["data file: LIST"])), voxels))).toBe(
      "format",
    );
    expect(() => nrrdDataFile(header(["data file: slice%03d.raw 1 10 1"]))).toThrow();
    const skipped = header(lines("gzip", ["data file: scan.raw.gz", "byte skip: 1"]));
    expect(await code(deidentifyNrrd(skipped, gzipNamed(voxels, "x")))).toBe("format");
    expect(await code(deidentifyNrrd(header(lines("zip", ["data file: x"])), voxels))).toBe(
      "format",
    );
  });
});
