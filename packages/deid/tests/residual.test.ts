// Regression tests for the internal review's finding L3 (WP-42): free-text channels that survived
// de-identification of NRRD, JPEG and PNG files. Each probe plants the identifier where the review
// found a channel and asserts that it is absent from the output, decoded where the output is
// compressed or encoded, or that the file is refused.
import { crc32, deflateSync, gunzipSync, gzipSync, inflateSync } from "node:zlib";
import { photoPng } from "@yggdrasil/scripts/synthetic";
import type { DicomDataset } from "dcmjs";
import { describe, expect, it } from "vitest";
import {
  type DeidError,
  deidentifyJpeg,
  deidentifyNrrd,
  deidentifyPart10,
  deidentifyPng,
  type FileDeidResult,
} from "../src/index.ts";
import { ascii, concat, iccProfile, leaks, PLANTED } from "./files.ts";
import { part10, uidKey } from "./helpers.ts";

const code = async (run: () => Promise<unknown> | unknown) => {
  try {
    await run();
    return undefined;
  } catch (error) {
    return (error as DeidError).code;
  }
};

// --- NRRD -----------------------------------------------------------------------------------------

/** 3×2×2 int16 voxels, little-endian. */
const VOXELS = new Uint8Array(24).map((_, i) => (i * 37) % 256);
const VALUES = Array.from(new Int16Array(VOXELS.buffer));

const nrrd = (lines: readonly string[], data: Uint8Array | string) =>
  concat([
    ascii(`${["NRRD0004", ...lines].join("\n")}\n\n`),
    typeof data === "string" ? ascii(data) : data,
  ]);

const GEOMETRY = [
  "type: short",
  "dimension: 3",
  "space: left-posterior-superior",
  "sizes: 3 2 2",
  "space directions: (1.5,0,0) (0,1.5,0) (0,0,3)",
  "endian: little",
  "space origin: (-10,-20,30)",
];

const withEncoding = (encoding: string, extra: readonly string[] = []) => [
  ...GEOMETRY,
  `encoding: ${encoding}`,
  ...extra,
];

/** The header and the payload of an attached NRRD. */
function split(bytes: Uint8Array): { header: string; payload: Uint8Array } {
  const text = Buffer.from(bytes).toString("latin1");
  const end = text.indexOf("\n\n");
  return { header: text.slice(0, end), payload: bytes.subarray(end + 2) };
}

/** Whether the planted identifier survives in the header or in the decoded payload. */
function nrrdLeaks(result: FileDeidResult, encoding: string): boolean {
  const { header, payload } = split(result.bytes);
  const decoded = encoding === "gzip" ? new Uint8Array(gunzipSync(payload)) : payload;
  const hex =
    encoding === "hex"
      ? new Uint8Array(
          Buffer.from(Buffer.from(payload).toString("latin1").replace(/\s/g, ""), "hex"),
        )
      : new Uint8Array();
  return leaks(ascii(header)) || leaks(decoded) || leaks(hex);
}

describe("NRRD residual text (L3)", () => {
  it("drops units and space units that are not units", async () => {
    const file = nrrd(
      withEncoding("raw", [`space units: "mm" "mm" "${PLANTED}"`, `units: "${PLANTED}" "mm" "mm"`]),
      VOXELS,
    );
    const result = await deidentifyNrrd(file);
    expect(nrrdLeaks(result, "raw")).toBe(false);
  });

  it("keeps units that are units", async () => {
    const file = nrrd(withEncoding("raw", ['space units: "mm" "mm" "mm"']), VOXELS);
    const { header } = split((await deidentifyNrrd(file)).bytes);
    expect(header).toContain('space units: "mm" "mm" "mm"');
  });

  it("refuses free text after the type or the dimension", async () => {
    const typed = nrrd(["type: short Doe John", ...GEOMETRY.slice(1), "encoding: raw"], VOXELS);
    expect(await code(() => deidentifyNrrd(typed))).toBe("format");
    const dimension = nrrd(
      [GEOMETRY[0] as string, "dimension: 3 MRN-0042", ...GEOMETRY.slice(2), "encoding: raw"],
      VOXELS,
    );
    expect(await code(() => deidentifyNrrd(dimension))).toBe("format");
  });

  it("removes a carriage return and the text after it inside a field", async () => {
    const lines = withEncoding("raw").map((line) =>
      line.startsWith("endian") ? `endian: little\r${PLANTED}` : line,
    );
    const file = nrrd(lines, VOXELS);
    const outcome = await deidentifyNrrd(file).then(
      (result) => (nrrdLeaks(result, "raw") ? "leak" : "clean"),
      (error: DeidError) => error.code,
    );
    expect(["clean", "format"]).toContain(outcome);
  });

  it("keeps exactly the declared voxels of gzip data, dropping text inflated after them", async () => {
    const file = nrrd(withEncoding("gzip"), gzipSync(concat([VOXELS, ascii(PLANTED)])));
    const result = await deidentifyNrrd(file);
    expect(nrrdLeaks(result, "gzip")).toBe(false);
    expect(Buffer.from(gunzipSync(split(result.bytes).payload)).equals(Buffer.from(VOXELS))).toBe(
      true,
    );
    expect(result.changes).toContainEqual({ field: "trailing data", action: "X" });
  });

  it("drops a second gzip member holding text", async () => {
    const file = nrrd(withEncoding("gzip"), concat([gzipSync(VOXELS), gzipSync(ascii(PLANTED))]));
    const outcome = await deidentifyNrrd(file).then(
      (result) => (nrrdLeaks(result, "gzip") ? "leak" : "clean"),
      (error: DeidError) => error.code,
    );
    expect(["clean", "format"]).toContain(outcome);
  });

  it("parses text data into values, dropping text after them", async () => {
    const file = nrrd(withEncoding("ascii"), `${VALUES.join(" ")}\n${PLANTED}\n`);
    const result = await deidentifyNrrd(file);
    expect(nrrdLeaks(result, "ascii")).toBe(false);
    const values = Buffer.from(split(result.bytes).payload)
      .toString("latin1")
      .trim()
      .split(/\s+/)
      .map(Number);
    expect(values).toEqual(VALUES);
  });

  it("parses hex data into bytes, dropping text and bytes after them", async () => {
    const hex = Buffer.from(concat([VOXELS, ascii(PLANTED)])).toString("hex");
    const file = nrrd(withEncoding("hex"), `${hex}\n${PLANTED}\n`);
    const result = await deidentifyNrrd(file);
    expect(nrrdLeaks(result, "hex")).toBe(false);
    const payload = Buffer.from(split(result.bytes).payload).toString("latin1").replace(/\s/g, "");
    expect(payload).toBe(Buffer.from(VOXELS).toString("hex"));
  });

  it("refuses bzip2 data", async () => {
    const file = nrrd(withEncoding("bzip2"), concat([ascii("BZh9"), ascii(PLANTED)]));
    expect(await code(() => deidentifyNrrd(file))).toBe("format");
  });
});

// --- JPEG -----------------------------------------------------------------------------------------

const segment = (marker: number, payload: Uint8Array) => {
  const head = new Uint8Array([0xff, marker, 0, 0]);
  new DataView(head.buffer).setUint16(2, payload.length + 2);
  return concat([head, payload]);
};

const SOI = new Uint8Array([0xff, 0xd8]);
const EOI = new Uint8Array([0xff, 0xd9]);
const DQT = segment(
  0xdb,
  new Uint8Array(65).map((_, i) => i),
);
const SOF = segment(0xc0, new Uint8Array([8, 0, 16, 0, 16, 1, 1, 0x11, 0]));
const DHT = segment(0xc4, new Uint8Array([0, 1, ...new Array(15).fill(0), 0]));
const SCAN = concat([segment(0xda, new Uint8Array([1, 1, 0, 0, 63, 0])), new Uint8Array([0x12])]);
const jpeg = (...extra: Uint8Array[]) => concat([SOI, ...extra, DQT, SOF, DHT, SCAN, EOI]);

const icc = (profile: Uint8Array) =>
  segment(0xe2, concat([ascii("ICC_PROFILE\0"), new Uint8Array([1, 1]), profile]));

describe("JPEG residual text (L3)", () => {
  it("drops JPGn and reserved marker segments", () => {
    for (const marker of [0xf0, 0xf7, 0xfd, 0x30, 0xbf]) {
      const file = jpeg(segment(marker, ascii(PLANTED)));
      const outcome = (() => {
        try {
          return leaks(deidentifyJpeg(file).bytes) ? "leak" : "clean";
        } catch (error) {
          return (error as DeidError).code;
        }
      })();
      expect([marker, outcome]).toEqual([marker, expect.stringMatching(/^(clean|format)$/)]);
    }
  });

  it("truncates the Adobe segment to its fixed fields", () => {
    const adobe = segment(
      0xee,
      concat([ascii("Adobe"), new Uint8Array([0, 100, 0, 0, 0, 0, 1]), ascii(PLANTED)]),
    );
    const result = deidentifyJpeg(jpeg(adobe));
    expect(leaks(result.bytes)).toBe(false);
    const kept = segment(0xee, concat([ascii("Adobe"), new Uint8Array([0, 100, 0, 0, 0, 0, 1])]));
    expect(Buffer.from(result.bytes).includes(Buffer.from(kept))).toBe(true);
  });

  it("drops APP2 segments that are not an ICC profile", () => {
    const text = segment(
      0xe2,
      concat([ascii("ICC_PROFILE\0"), new Uint8Array([1, 1]), ascii(PLANTED)]),
    );
    expect(leaks(deidentifyJpeg(jpeg(text)).bytes)).toBe(false);
    const appended = icc(concat([iccProfile(), ascii(PLANTED)]));
    expect(leaks(deidentifyJpeg(jpeg(appended)).bytes)).toBe(false);
    const other = segment(0xe2, concat([ascii("FPXR\0"), ascii(PLANTED)]));
    expect(leaks(deidentifyJpeg(jpeg(other)).bytes)).toBe(false);
  });

  it("keeps an ICC profile that parses as one", () => {
    const kept = icc(iccProfile());
    const result = deidentifyJpeg(jpeg(kept));
    expect(Buffer.from(result.bytes).includes(Buffer.from(kept))).toBe(true);
  });

  it("drops a JFXX thumbnail", () => {
    const jfxx = segment(
      0xe0,
      concat([ascii("JFXX\0"), new Uint8Array([0x13, 1, 1]), ascii(PLANTED)]),
    );
    expect(leaks(deidentifyJpeg(jpeg(jfxx)).bytes)).toBe(false);
  });
});

// --- PNG ------------------------------------------------------------------------------------------

function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(ascii(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function pngChunks(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: { type: string; data: Uint8Array }[] = [];
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    chunks.push({
      type: Buffer.from(png.subarray(at + 4, at + 8)).toString("latin1"),
      data: png.subarray(at + 8, at + 8 + length),
    });
    at += 12 + length;
  }
  return chunks;
}

const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The seed photo with `extra` chunks after IHDR and `idat` as its image data. */
function png(extra: Uint8Array[], idat?: (data: Uint8Array) => Uint8Array) {
  const chunks = pngChunks(photoPng(16, 12));
  const out: Uint8Array[] = [SIGNATURE];
  for (const { type, data } of chunks) {
    out.push(chunk(type, type === "IDAT" && idat ? idat(data) : data));
    if (type === "IHDR") out.push(...extra);
  }
  return concat(out);
}

describe("PNG residual text (L3)", () => {
  it("rewrites the iCCP profile name", () => {
    const iccp = chunk(
      "iCCP",
      concat([ascii(PLANTED), new Uint8Array([0, 0]), deflateSync(iccProfile())]),
    );
    const result = deidentifyPng(png([iccp]));
    expect(leaks(result.bytes)).toBe(false);
    const kept = pngChunks(result.bytes).find(({ type }) => type === "iCCP");
    expect(kept).toBeDefined();
    const data = kept?.data ?? new Uint8Array();
    const nul = data.indexOf(0);
    expect(Buffer.from(inflateSync(data.subarray(nul + 2))).equals(Buffer.from(iccProfile()))).toBe(
      true,
    );
  });

  it("drops data after the zlib stream in IDAT", () => {
    const file = png([], (data) => concat([data, ascii(PLANTED)]));
    const result = deidentifyPng(file);
    expect(leaks(result.bytes)).toBe(false);
    const idat = concat(
      pngChunks(result.bytes)
        .filter(({ type }) => type === "IDAT")
        .map(({ data }) => data),
    );
    const original = concat(
      pngChunks(photoPng(16, 12))
        .filter(({ type }) => type === "IDAT")
        .map(({ data }) => data),
    );
    expect(Buffer.from(idat).equals(Buffer.from(original))).toBe(true);
  });
});

// --- Clean Descriptors ----------------------------------------------------------------------------

describe("Clean Descriptors (L3)", () => {
  const settings = {
    profile: "ps3.15-basic",
    options: ["clean-descriptors"],
    uidKey,
    pseudonym: "P-001",
  } as const;
  const dataset: DicomDataset = {
    "00080016": { vr: "UI", Value: ["1.2.840.10008.5.1.4.1.1.7"] },
    "00080018": { vr: "UI", Value: ["1.2.826.0.1.99"] },
    "00080060": { vr: "CS", Value: ["OT"] },
    "00100010": { vr: "PN", Value: [{ Alphabetic: "Rossi^Mario" }] },
    "00100020": { vr: "LO", Value: ["MRN4471"] },
    // Case, diacritics, letters run into digits, and a possessive.
    "0008103E": { vr: "LO", Value: ["ROSSI2024 rossì's head, MARIO mrn4471 axial"] },
  };

  it("scrubs the removed values' words case-insensitively on word boundaries", async () => {
    const { bytes } = await deidentifyPart10(part10(dataset), settings);
    const text = Buffer.from(bytes).toString("latin1").toLowerCase();
    for (const token of ["rossi", "rossì", "mario", "mrn4471"]) expect(text).not.toContain(token);
    expect(text).toContain("axial");
  });

  it("returns the cleaned value with the change, for the review screen", async () => {
    const { changes } = await deidentifyPart10(part10(dataset), settings);
    const cleaned = changes.find(({ keyword }) => keyword === "SeriesDescription");
    expect(cleaned?.action).toBe("C");
    expect(cleaned?.value).toMatch(/axial$/);
    expect(cleaned?.value?.toLowerCase()).not.toContain("rossi");
  });
});
