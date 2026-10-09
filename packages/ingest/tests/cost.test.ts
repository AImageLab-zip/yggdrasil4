// What ingest reads and de-identifies per file (WP-71): the scan reads a DICOM file only up to its
// pixel data, the review and `describe` de-identify headers alone, and only `prepare` reads and
// de-identifies the whole file, once.
import type { IngestContext } from "@yggdrasil/plugin-api";
import { ctSeries, newUid, niftiVolume, withoutPreamble } from "@yggdrasil/scripts/synthetic";
import type { ManifestModality } from "@yggdrasil/specs";
import { describe, expect, it, vi } from "vitest";
import { createIngest } from "../src/pipeline.ts";

const counts = vi.hoisted(() => ({ whole: 0 }));
vi.mock("@yggdrasil/deid", async (original) => {
  const deid = await original<typeof import("@yggdrasil/deid")>();
  return {
    ...deid,
    deidentifyPart10: (...args: Parameters<typeof deid.deidentifyPart10>) => {
      counts.whole++;
      return deid.deidentifyPart10(...args);
    },
  };
});

/** A file that counts the bytes read from it, and whether it was read whole. */
class Counted {
  read = 0;
  whole = 0;
  readonly name: string;
  readonly size: number;

  constructor(
    readonly path: string,
    private readonly bytes: Uint8Array<ArrayBuffer>,
  ) {
    this.name = path.slice(path.lastIndexOf("/") + 1);
    this.size = bytes.length;
  }

  slice(start = 0, end = this.size) {
    const part = this.bytes.slice(start, Math.min(end, this.size));
    return {
      arrayBuffer: async () => {
        this.read += part.length;
        if (part.length === this.size) this.whole++;
        return part.buffer;
      },
    };
  }

  async arrayBuffer() {
    this.read += this.size;
    this.whole++;
    return this.bytes.slice().buffer;
  }
}

const entry: ManifestModality = {
  id: "ct",
  plugin: "ygg.volume@1",
  name: "CT",
  formats: ["dicom", "nifti"],
  deid: { profile: "ps3.15-basic", options: ["retain-long-modified-dates"] },
};
const context: IngestContext = {
  entry,
  uidKey: new Uint8Array(32).fill(3),
  dateShiftDays: -3,
  pseudonym: "PSN-9",
};

describe("ingest cost", () => {
  it("scans a large DICOM series from its headers and de-identifies each file once", async () => {
    // Three 2048² slices: 8 MiB of pixel data each, behind a header of about a kilobyte; the last
    // one without its preamble (WP-70).
    const slices = ctSeries("Doe^Jane", {
      slices: 3,
      size: 2048,
      studyUid: newUid(),
      value: () => 0,
    }).files.map((bytes, i) => (i === 2 ? withoutPreamble(bytes, "meta") : bytes));
    const files = slices.map(
      (bytes, i) => new Counted(`ct/slice-${i}.dcm`, bytes as Uint8Array<ArrayBuffer>),
    );
    const pipeline = createIngest({ formats: ["dicom", "nifti"], dicomModalities: ["CT"] });
    await pipeline.open(
      files as unknown as File[],
      files.map(({ path }) => path),
    );
    const done: number[] = [];
    const channel = new MessageChannel();
    channel.port2.onmessage = (event: MessageEvent<number>) => done.push(event.data);
    const { series, rejected } = await pipeline.scan([entry], channel.port1);
    expect(rejected).toEqual([]);
    expect(series).toHaveLength(1);
    const [scanned] = series;
    if (!scanned) throw new Error("no series");
    expect(scanned.assets).toHaveLength(3);
    for (const file of files) {
      expect(file.size).toBeGreaterThan(8 * 1024 * 1024);
      // The head the accept rules read, and nothing of the pixel data beyond it.
      expect(file.read).toBeLessThanOrEqual(16 * 1024);
      expect(file.whole).toBe(0);
    }
    await vi.waitFor(() => expect(done.sort()).toEqual([0, 1, 2]));
    channel.port2.close();

    // The review and the description de-identify the headers; neither reads a whole file.
    const before = files.map(({ read }) => read);
    const reviews = await pipeline.review(scanned, context);
    expect(reviews[0]?.changes).toContainEqual({ field: "SOPInstanceUID", action: "U" });
    expect(reviews[0]?.changes.slice(0, 2)).toEqual([
      { field: "PatientName", action: "P" },
      { field: "PatientID", action: "P" },
    ]);
    await pipeline.describe(scanned, context);
    const identities = await pipeline.identify(scanned, context);
    expect(counts.whole).toBe(0);
    files.forEach((file, i) => {
      expect(file.whole).toBe(0);
      expect(file.read - (before[i] ?? 0)).toBeLessThanOrEqual(3 * 16 * 1024);
    });

    // Preparing reads and de-identifies each file once; the identities match what it writes.
    for (let i = 0; i < 3; i++) {
      const prepared = await pipeline.prepare(scanned, i, context);
      expect(prepared.meta.dicom?.sopInstanceUid).toBe(identities[i]);
      expect(identities[i]).toMatch(/^2\.25\.\d+$/);
    }
    expect(counts.whole).toBe(3);
    for (const file of files) expect(file.whole).toBe(1);
  });

  it("identifies other formats by their prepared bytes", async () => {
    const nifti = new Counted("case/t1.nii", niftiVolume(4, 4, 2) as Uint8Array<ArrayBuffer>);
    const pipeline = createIngest({ formats: ["dicom", "nifti"], dicomModalities: ["CT"] });
    await pipeline.open([nifti as unknown as File], [nifti.path]);
    const { series } = await pipeline.scan([entry]);
    const [scanned] = series;
    if (!scanned) throw new Error("no series");
    // Keyed by path, so picking the same folder again gives the same key.
    expect(scanned.key).toBe("file case/t1.nii");
    expect(await pipeline.identify(scanned, context)).toEqual([null]);
  });
});
