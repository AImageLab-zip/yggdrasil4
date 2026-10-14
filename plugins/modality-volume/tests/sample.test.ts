import { readVolumeFile } from "@yggdrasil/cornerstone/volume-file";
import { describe, expect, test } from "vitest";
import { volume } from "../src/index.ts";
import { contrastOf, SAMPLE_VOLUME, sampleVolume } from "../src/sample.ts";

describe("the wizard preview's sample (WP-73, WP-106)", () => {
  test("is a NIfTI-1 head centred on the origin; CSF follows the contrast", async () => {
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

  test("gives a series per sequence, a contrast from each name", () => {
    expect(contrastOf({ id: "a", name: "T1c" })).toBe("t1c");
    expect(contrastOf({ id: "flair" })).toBe("flair");
    expect(contrastOf({ id: "dwi" }, 1)).toBe("t2");
    const series = volume.previewSamples?.([
      { id: "t1", name: "T1" },
      { id: "t2", name: "T2" },
    ]);
    expect(series?.map((s) => s.sequence)).toEqual(["t1", "t2"]);
    expect(volume.previewSamples?.([])).toHaveLength(1);
    expect(series?.[0]?.assets[0]?.meta.format).toBe("nifti");
  });
});
