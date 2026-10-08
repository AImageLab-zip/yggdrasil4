// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { UploadSource } from "./client.ts";
import { type SealedMeta, seriesLayout, UploadRun } from "./run.ts";

const source = (id: string) => ({ slot: { id, size: 10 } }) as unknown as UploadSource;

describe("UploadRun", () => {
  it("drops its plaintext on Lock and keeps what resuming needs", () => {
    const run = new UploadRun();
    const patient = run.id("patient:file:MRN-1");
    run.written.add("patient:file:MRN-1");
    run.complete.add("s#0");
    run.assetIds.set("s#0", "done");
    run.assetMetas.set("s#0", { id: "done", meta: { kind: "asset" } as never });
    run.assetIds.set("s#1", "in-flight");
    run.assetMetas.set("s#1", { id: "in-flight", meta: { kind: "asset" } as never });
    run.batches.set("s", { indices: [1], sources: [source("in-flight")] });
    run.parts.set("in-flight", new Set([1, 2]));
    run.parts.set("done", new Set([1]));

    run.dropPlaintext();

    expect(run.batches.size).toBe(0);
    expect(run.assetMetas.size).toBe(0);
    expect([...run.abandoned]).toEqual(["in-flight"]);
    expect(run.parts.has("in-flight")).toBe(false);
    expect(run.parts.has("done")).toBe(true);
    expect(run.assetIds.get("s#0")).toBe("done");
    expect(run.id("patient:file:MRN-1")).toBe(patient);
    expect(run.written.has("patient:file:MRN-1")).toBe(true);
    expect(run.complete.has("s#0")).toBe(true);
  });
});

describe("seriesLayout (volume-v1 §7)", () => {
  const dicom = (id: string, k: number, echoNumber?: number): SealedMeta => ({
    id,
    meta: {
      kind: "asset",
      format: "dicom",
      mediaType: "application/dicom",
      dicom: {
        rows: 2,
        columns: 2,
        imagePositionPatient: [0, 0, 3 * k],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        ...(echoNumber === undefined ? {} : { echoNumber }),
      },
    },
  });
  const geometry = {
    dimensions: [2, 2, 2],
    spacing: [1, 1, 3],
    origin: [0, 0, 0],
    direction: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  };

  it("gives a dual-echo series volume 0's geometry and both keys", () => {
    const metas = [dicom("a", 0, 2), dicom("b", 1, 2), dicom("c", 0, 1), dicom("d", 1, 1)];
    expect(seriesLayout(metas)).toEqual({
      geometry,
      volumes: [{ echoNumber: 1 }, { echoNumber: 2 }],
    });
    expect(seriesLayout([dicom("a", 0), dicom("b", 1)])).toEqual({ geometry });
    expect(seriesLayout([dicom("a", 0), dicom("b", 0)])).toEqual({});
  });

  it("lists a 4D NIfTI file's volumes by index", () => {
    const nifti: SealedMeta = {
      id: "n",
      meta: { kind: "asset", format: "nifti", mediaType: "application/gzip" },
      volume: geometry as SealedMeta["volume"],
      volumes: 3,
    };
    expect(seriesLayout([nifti])).toEqual({
      geometry,
      volumes: [{ index: 0 }, { index: 1 }, { index: 2 }],
    });
    expect(seriesLayout([{ ...nifti, volumes: undefined }])).toEqual({ geometry });
  });
});
