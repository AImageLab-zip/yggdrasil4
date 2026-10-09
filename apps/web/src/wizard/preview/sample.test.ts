import { inflateSync } from "node:zlib";
import { readVolumeFile } from "@yggdrasil/cornerstone/volume-file";
import { describe, expect, test } from "vitest";
import {
  contrastOf,
  SAMPLE_PHOTO,
  SAMPLE_VOLUME,
  samplePhoto,
  sampleSeries,
  sampleVolume,
} from "./sample.ts";

describe("sample images", () => {
  test("the sample volume is a NIfTI-1 head centred on the origin; CSF follows the contrast", async () => {
    const { nx, ny, nz, spacing } = SAMPLE_VOLUME;
    const centre = (i: number, j: number, k: number) => i + nx * (j + ny * k);
    const values = async (contrast: Parameters<typeof sampleVolume>[0]) => {
      const { geometry, scalars } = await readVolumeFile(sampleVolume(contrast), "nifti");
      expect(geometry.dimensions).toEqual([nx, ny, nz]);
      expect(geometry.spacing).toEqual([spacing, spacing, spacing]);
      return {
        csf: scalars[centre(nx / 2, ny / 2, nz / 2)] ?? -1,
        outside: scalars[0] ?? -1,
      };
    };
    const t1 = await values("t1");
    const t2 = await values("t2");
    const flair = await values("flair");
    expect(t1.outside).toBe(0);
    expect(t2.csf).toBe(1000);
    expect(t1.csf).toBeLessThan(t2.csf);
    expect(flair.csf).toBeLessThan(t2.csf);
  });

  test("the sample photo is a valid RGB PNG", () => {
    const png = samplePhoto();
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer);
    expect(view.getUint32(16)).toBe(SAMPLE_PHOTO.width);
    expect(view.getUint32(20)).toBe(SAMPLE_PHOTO.height);
    const idat = view.getUint32(33);
    const raw = inflateSync(png.subarray(41, 41 + idat));
    expect(raw.length).toBe(SAMPLE_PHOTO.height * (1 + SAMPLE_PHOTO.width * 3));
  });

  test("an entry gets a series per sequence, a contrast from each name", () => {
    expect(contrastOf({ id: "a", name: "T1c" })).toBe("t1c");
    expect(contrastOf({ id: "flair" })).toBe("flair");
    expect(contrastOf({ id: "dwi" }, 1)).toBe("t2");
    const series = sampleSeries("ygg.volume@1", [
      { id: "t1", name: "T1" },
      { id: "t2", name: "T2" },
    ]);
    expect(series.map((s) => s.sequence)).toEqual(["t1", "t2"]);
    expect(sampleSeries("ygg.volume@1", [])).toHaveLength(1);
    expect(sampleSeries("ygg.image2d@1", [])[0]?.data.assets[0]?.meta.format).toBe("png");
    expect(sampleSeries("ygg.forms@1", [])).toEqual([]);
  });
});
