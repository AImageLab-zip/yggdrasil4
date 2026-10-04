import { readPart10 } from "@yggdrasil/deid";
import type { IngestContext, IngestPipeline, ScannedSeries } from "@yggdrasil/plugin-api";
import { ctSeries, newUid, niftiVolume, photoPng } from "@yggdrasil/scripts/synthetic";
import { type ManifestModality, validate } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { createIngest } from "../src/pipeline.ts";

const ascii = (text: string) => new TextEncoder().encode(text);
const file = (path: string, bytes: Uint8Array) => ({
  file: new File([bytes as Uint8Array<ArrayBuffer>], path.slice(path.lastIndexOf("/") + 1)),
  path,
});

async function opened(pipeline: IngestPipeline, entries: ManifestModality[], list: typeof files) {
  await pipeline.open(
    list.map(({ file }) => file),
    list.map(({ path }) => path),
  );
  return pipeline.scan(entries);
}

const brain: ManifestModality = {
  id: "brain",
  plugin: "ygg.volume@1",
  name: "Brain MRI",
  formats: ["dicom", "nifti", "nrrd"],
  sequences: [
    { id: "t1", name: "T1" },
    { id: "t1c", name: "T1c" },
    { id: "t2", name: "T2" },
    { id: "flair", name: "FLAIR" },
  ],
  deid: { profile: "ps3.15-basic", options: ["retain-long-modified-dates"] },
};

const context = (entry: ManifestModality): IngestContext => ({
  entry,
  uidKey: new Uint8Array(32).fill(7),
  dateShiftDays: -10,
  pseudonym: "PSN-001",
});

const study = newUid();
const mr = (description: string, options: { burnedIn?: boolean; patientId?: string } = {}) =>
  ctSeries("Doe^Jane", {
    slices: 2,
    size: 8,
    modality: "MR",
    description,
    patientId: options.patientId ?? "MRN-1",
    studyUid: options.patientId ? newUid() : study,
    studyDate: "20240301",
    burnedIn: options.burnedIn,
  }).files;

const [t1a, t1b] = mr("AX T1") as [Uint8Array, Uint8Array];
const files = [
  // Out of order: assets follow Instance Number.
  file("t1-2.dcm", t1b),
  file("t1-1.dcm", t1a),
  ...mr("AX T1C POST").map((bytes, i) => file(`t1c-${i}.dcm`, bytes)),
  ...mr("AX T2").map((bytes, i) => file(`t2-${i}.dcm`, bytes)),
  ...mr("T2 FLAIR", { burnedIn: true }).map((bytes, i) => file(`flair-${i}.dcm`, bytes)),
  ...mr("AX T1", { patientId: "MRN-2" }).map((bytes, i) => file(`p2-${i}.dcm`, bytes)),
  file("copy-of-t1-1.dcm", t1a),
  file(
    "xray.dcm",
    ctSeries("Doe^Jane", { slices: 1, size: 8, modality: "DX" }).files[0] ?? ascii(""),
  ),
  file("BraTS_7/BraTS_7_flair.nii", niftiVolume(4, 4, 2)),
  file(
    "case/scan.nhdr",
    ascii("NRRD0004\ntype: uchar\ndimension: 1\nsizes: 4\nencoding: raw\ndata file: scan.raw\n"),
  ),
  file("case/scan.raw", new Uint8Array([1, 2, 3, 4])),
  file("case/orphan.raw", new Uint8Array([1])),
  file("notes.txt", ascii("not an image")),
];

const volume = () =>
  createIngest({ formats: ["dicom", "nifti", "nrrd"], dicomModalities: ["CT", "MR", "PT"] });
const byLabel = (series: readonly ScannedSeries[], label: string) => {
  const found = series.find((item) => item.label === label);
  if (!found) throw new Error(`no series ${label}`);
  return found;
};

describe("volume ingest", () => {
  it("groups DICOM by patient, study and series and assigns sequences", async () => {
    const { series, rejected } = await opened(volume(), [brain], files);
    const index = (path: string) => files.findIndex((item) => item.path === path);
    expect(rejected).toEqual([
      { file: index("copy-of-t1-1.dcm"), code: "duplicate" },
      // The accept rules read its Modality: not one of this plugin's.
      { file: index("xray.dcm"), code: "format" },
      { file: index("case/orphan.raw"), code: "nrrd-data" },
      { file: index("notes.txt"), code: "format" },
    ]);
    expect(series).toHaveLength(7);
    const t1 = series.find((item) => item.label === "AX T1" && item.patient === "MRN-1");
    expect(t1).toMatchObject({
      patient: "MRN-1",
      study,
      modality: "brain",
      entries: ["brain"],
      sequence: "t1",
      format: "dicom",
      assets: [[index("t1-1.dcm")], [index("t1-2.dcm")]],
      riskFlags: [],
    });
    expect(byLabel(series, "AX T1C POST").sequence).toBe("t1c");
    expect(byLabel(series, "AX T2").sequence).toBe("t2");
    expect(byLabel(series, "T2 FLAIR")).toMatchObject({
      sequence: "flair",
      riskFlags: ["burned-in-annotation"],
    });
    expect(series.filter((item) => item.patient === "MRN-2")).toHaveLength(1);
    // Other formats: one series per file, the folder standing for patient and study.
    expect(byLabel(series, "BraTS_7_flair.nii")).toMatchObject({
      patient: "BraTS_7",
      study: "BraTS_7",
      sequence: "flair",
      format: "nifti",
    });
    expect(byLabel(series, "scan.nhdr")).toMatchObject({
      patient: "case",
      format: "nrrd",
      assets: [[index("case/scan.nhdr"), index("case/scan.raw")]],
    });
  });

  it("describes, reviews and prepares a DICOM series", async () => {
    const pipeline = volume();
    const { series } = await opened(pipeline, [brain], files);
    const flair = byLabel(series, "T2 FLAIR");
    const described = await pipeline.describe(flair, context(brain));
    // Study Date kept by the option and moved by the patient's shift.
    expect(described.study).toEqual({ date: "2024-02-20" });
    expect(validate("urn:ygg:schema:data:entity-meta:1", described.meta).ok).toBe(true);
    expect(described.meta.description).toBeUndefined(); // Series Description: X.
    expect(described.meta.header).toMatchObject({ Modality: "MR", PixelSpacing: [4, 4] });
    expect(validate("urn:ygg:schema:deid:receipt:1", described.receipt).ok).toBe(true);
    expect(described.receipt).toMatchObject({
      options: ["retain-long-modified-dates"],
      riskFlags: ["burned-in-annotation"],
    });

    const review = await pipeline.review(flair, context(brain));
    expect(review.map(({ files: paths }) => paths)).toEqual([["flair-0.dcm"], ["flair-1.dcm"]]);
    const fields = review[0]?.changes.map(({ field, action }) => `${action} ${field}`);
    expect(fields).toEqual(
      expect.arrayContaining(["U SOPInstanceUID", "X SeriesDescription", "C StudyDate"]),
    );

    const prepared = await pipeline.prepare(flair, 1, context(brain));
    expect(validate("urn:ygg:schema:data:entity-meta:1", prepared.meta).ok).toBe(true);
    expect(prepared.meta).toMatchObject({
      format: "dicom",
      mediaType: "application/dicom",
      dicom: { instanceNumber: 2, rows: 8, columns: 8, imagePositionPatient: [-14, -14, 0] },
    });
    expect(prepared.meta.dicom?.sopInstanceUid).toMatch(/^2\.25\./);
    const written = readPart10(prepared.bytes).dict;
    expect(written["00100020"]?.Value).toEqual(["PSN-001"]);
    // The same input gives the same bytes, so an interrupted upload can prepare it again.
    const again = await pipeline.prepare(flair, 1, context(brain));
    expect(Buffer.from(again.bytes).equals(Buffer.from(prepared.bytes))).toBe(true);
  });

  it("prepares NIfTI and joined NRRD files with file receipts", async () => {
    const pipeline = volume();
    const { series } = await opened(pipeline, [brain], files);
    const nifti = byLabel(series, "BraTS_7_flair.nii");
    const described = await pipeline.describe(nifti, context(brain));
    expect(described.study).toEqual({});
    expect(described.receipt).toMatchObject({ profile: { id: "ps3.15-basic" }, riskFlags: [] });
    const asset = await pipeline.prepare(nifti, 0, context(brain));
    expect(asset.meta).toEqual({
      kind: "asset",
      format: "nifti",
      mediaType: "application/octet-stream",
    });
    const nrrd = await pipeline.prepare(byLabel(series, "scan.nhdr"), 0, context(brain));
    const text = new TextDecoder().decode(nrrd.bytes);
    expect(text).not.toContain("data file");
    expect(new Uint8Array(nrrd.bytes).slice(-4)).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("rejects series no manifest entry takes", async () => {
    const ctOnly: ManifestModality = { id: "ct", plugin: "ygg.volume@1", formats: ["dicom"] };
    const { series, rejected } = await opened(volume(), [ctOnly], files.slice(0, 2));
    expect(series[0]).toMatchObject({ modality: "ct", entries: ["ct"] });
    expect(series[0]?.sequence).toBeUndefined();
    const nifti = files.filter(({ path }) => path.endsWith(".nii"));
    expect((await opened(volume(), [ctOnly], nifti)).rejected).toEqual([
      { file: 0, code: "no-entry" },
    ]);
    expect(rejected).toEqual([]);
  });
});

describe("image ingest", () => {
  const entries: ManifestModality[] = [
    { id: "xray", plugin: "ygg.image2d@1", formats: ["dicom"] },
    {
      id: "photo",
      plugin: "ygg.image2d@1",
      formats: ["png", "jpeg"],
      deid: { profile: "strip-metadata" },
    },
  ];
  const images = [
    file("lesion/a.png", photoPng(16, 12)),
    file(
      "xray.dcm",
      ctSeries("Doe^Jane", { slices: 1, size: 8, modality: "DX" }).files[0] ?? ascii(""),
    ),
  ];

  it("flags photos and keeps their size", async () => {
    const pipeline = createIngest({ formats: ["dicom", "png", "jpeg"], dicomModalities: ["DX"] });
    const { series } = await opened(pipeline, entries, images);
    const photo = byLabel(series, "a.png");
    expect(photo).toMatchObject({ modality: "photo", entries: ["photo"], riskFlags: ["photo"] });
    expect(series.find((item) => item.format === "dicom")?.modality).toBe("xray");
    const photoEntry = entries[1] as ManifestModality;
    const described = await pipeline.describe(photo, context(photoEntry));
    expect(described.receipt).toMatchObject({
      profile: { id: "strip-metadata" },
      riskFlags: ["photo"],
    });
    const asset = await pipeline.prepare(photo, 0, context(photoEntry));
    expect(asset.meta).toEqual({
      kind: "asset",
      format: "png",
      mediaType: "image/png",
      image: { width: 16, height: 12 },
    });
  });
});
