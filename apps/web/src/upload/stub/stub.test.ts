import { createIngest } from "@yggdrasil/ingest";
import { IMAGE2D_INGEST } from "@yggdrasil/modality-image2d/ingest";
import type { ScannedSeries } from "@yggdrasil/plugin-api";
import { photoPng } from "@yggdrasil/scripts/synthetic";
import type { ManifestModality } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { createStubIngest, stubFile, stubHeader, stubRules, withStub } from "./stub.ts";

const ct: ManifestModality = {
  id: "ct",
  plugin: "ygg.volume@1",
  deid: { profile: "ps3.15-basic" },
};

function file(name: string, header: Parameters<typeof stubFile>[0], payload: number[]): File {
  return new File([stubFile(header, new Uint8Array(payload))], name);
}

describe("stub ingest", () => {
  it("groups files by patient, study and series and strips the header", async () => {
    const header = { format: "dicom", modality: "ct", patient: "MRN-1", study: "S1", series: "A" };
    const files = [
      file("b.stub", header, [3, 4]),
      file("a.stub", { ...header, date: "2024-03-01", description: "Axial" }, [1, 2]),
      file("c.stub", { ...header, series: "B" }, [5]),
      file("x.stub", { ...header, modality: "mri" }, [6]),
      new File(["not a stub"], "y.txt"),
    ];
    const ingest = createStubIngest();
    await ingest.open(
      files,
      files.map((f) => f.name),
    );
    const { series, rejected } = await ingest.scan([ct]);
    expect(rejected).toEqual([
      { file: 3, code: "unknown-modality" },
      { file: 4, code: "malformed" },
    ]);
    expect(series.map((s) => [s.patient, s.study, s.assets])).toEqual([
      ["MRN-1", "S1", [[1], [0]]],
      ["MRN-1", "S1", [[2]]],
    ]);
    const first = series[0];
    if (!first) throw new Error("no series");
    const context = { entry: ct, uidKey: new Uint8Array(32), dateShiftDays: -10, pseudonym: "P-1" };
    // The described series reads its first asset (by name): `a.stub` holds the date.
    const described = await ingest.describe(first, context);
    expect(described.study).toEqual({ date: "2024-02-20" });
    expect(described.receipt.profile.id).toBe("ps3.15-basic");
    const asset = await ingest.prepare(first, 0, context);
    expect([...new Uint8Array(asset.bytes)]).toEqual([1, 2]);
    expect(asset.meta).toEqual({
      kind: "asset",
      format: "dicom",
      mediaType: "application/octet-stream",
    });
  });

  it("accepts only stub files of a rule's format", () => {
    const head = stubFile(
      { format: "png", modality: "photo", study: "S", series: "A" },
      new Uint8Array(),
    );
    const [dicom, png] = stubRules(["dicom", "png"]);
    const probe = { name: "a", size: head.length, head };
    expect(dicom?.matches(probe)).toBe(false);
    expect(png?.matches(probe)).toBe(true);
    expect(stubHeader(new TextEncoder().encode("YGG-STUB 1\n{bad"))).toBeNull();
  });

  it("puts the stub in front of a plugin's real ingest", async () => {
    const photo: ManifestModality = { id: "photo", plugin: "ygg.image2d@1", formats: ["png"] };
    const files = [
      new File([photoPng(4, 4) as Uint8Array<ArrayBuffer>], "real.png"),
      file("s.stub", { format: "png", modality: "photo", study: "S", series: "A" }, [9]),
      new File(["neither"], "z.txt"),
    ];
    const ingest = withStub(createIngest(IMAGE2D_INGEST));
    await ingest.open(
      files,
      files.map((f) => f.name),
    );
    const { series, rejected } = await ingest.scan([photo]);
    expect(series.map((s) => [s.key.split(" ")[0], s.assets])).toEqual([
      ["stub", [[1]]],
      ["real", [[0]]],
    ]);
    expect(rejected).toEqual([{ file: 2, code: "format" }]);
    const context = { entry: photo, uidKey: new Uint8Array(32), dateShiftDays: -1, pseudonym: "P" };
    const [stubbed, real] = series as [ScannedSeries, ScannedSeries];
    expect([...new Uint8Array((await ingest.prepare(stubbed, 0, context)).bytes)]).toEqual([9]);
    expect((await ingest.prepare(real, 0, context)).meta.format).toBe("png");
  });
});
