// The shared volume geometry vectors (specs/geometry/vectors/volume-v1.json), which the SDK's
// `test_volume_vectors.py` reads too: both find the same geometry and voxels.
import { readFileSync } from "node:fs";
import type { ViewerAsset } from "@yggdrasil/plugin-api";
import type { VolumeGeometry } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { dicomVolume } from "../src/geometry.ts";
import { sameGeometry } from "../src/labelmapFile.ts";
import { readVolumeFile, readVolumeGeometry } from "../src/volumeFile.ts";

interface Voxels {
  readonly base: number;
  readonly steps: readonly [number, number, number];
}

interface FileVector {
  readonly name: string;
  readonly format: "nifti" | "nrrd";
  readonly file: string;
  readonly geometry: VolumeGeometry;
  readonly voxels: Voxels;
}

interface DicomVector {
  readonly name: string;
  readonly rows: number;
  readonly columns: number;
  readonly pixelSpacing: [number, number];
  readonly imageOrientationPatient: [number, number, number, number, number, number];
  readonly slices: readonly { k: number; imagePositionPatient: [number, number, number] }[];
  readonly geometry: VolumeGeometry;
}

const vectors = JSON.parse(
  readFileSync(new URL("../../../specs/geometry/vectors/volume-v1.json", import.meta.url), "utf8"),
) as { files: FileVector[]; dicom: DicomVector[] };

const close = (actual: readonly number[], expected: readonly number[], digits = 5) =>
  expected.forEach((value, i) => {
    expect(actual[i]).toBeCloseTo(value, digits);
  });

function expectGeometry(actual: VolumeGeometry, expected: VolumeGeometry) {
  expect(actual.dimensions).toEqual(expected.dimensions);
  close(actual.spacing, expected.spacing);
  close(actual.origin, expected.origin, 4);
  actual.direction.forEach((d, a) => {
    close(d, expected.direction[a] ?? []);
  });
  // Within the §6 tolerances, as a labelmap reader compares them.
  expect(sameGeometry(actual, expected)).toBe(true);
}

const leftHanded = ({ direction: [x, y, z] }: VolumeGeometry) =>
  x[0] * (y[1] * z[2] - y[2] * z[1]) -
    y[0] * (x[1] * z[2] - x[2] * z[1]) +
    z[0] * (x[1] * y[2] - x[2] * y[1]) <
  0;

describe("volume-v1 vectors", () => {
  it("covers oblique and left-handed files of both formats", () => {
    for (const format of ["nifti", "nrrd"]) {
      const of = vectors.files.filter((v) => v.format === format);
      expect(of.some((v) => leftHanded(v.geometry))).toBe(true);
      expect(of.some((v) => v.geometry.direction.flat().every((c) => Math.abs(c) < 0.99))).toBe(
        true,
      );
    }
  });

  it.each(vectors.files.map((v) => [v.name, v] as const))(
    "%s: the header's geometry is the canonical one, and so is the reader's",
    async (_, vector) => {
      const file = Buffer.from(vector.file, "base64");
      expectGeometry(
        await readVolumeGeometry(new Uint8Array(file), vector.format),
        vector.geometry,
      );
      const { geometry, scalars } = await readVolumeFile(new Uint8Array(file), vector.format);
      expectGeometry(geometry, vector.geometry);
      const [I, J] = vector.geometry.dimensions;
      const { base, steps } = vector.voxels;
      const expected = Array.from(scalars, (_, n) => {
        const [i, j, k] = [n % I, Math.floor(n / I) % J, Math.floor(n / (I * J))];
        return base + i * steps[0] + j * steps[1] + k * steps[2];
      });
      expect(Array.from(scalars)).toEqual(expected);
      expect(scalars.length).toBe(vector.geometry.dimensions.reduce((a, b) => a * b, 1));
    },
  );

  it.each(vectors.dicom.map((v) => [v.name, v] as const))(
    "%s: the series' placement gives the canonical geometry",
    (_, vector) => {
      const assets = vector.slices.map(
        ({ k, imagePositionPatient }): ViewerAsset => ({
          id: `slice-${k}`,
          meta: {
            kind: "asset",
            format: "dicom",
            mediaType: "application/dicom",
            dicom: {
              rows: vector.rows,
              columns: vector.columns,
              pixelSpacing: vector.pixelSpacing,
              imageOrientationPatient: vector.imageOrientationPatient,
              imagePositionPatient,
            },
          },
        }),
      );
      const volume = dicomVolume(assets);
      if (!volume.ok) throw new Error(volume.reason);
      expectGeometry(volume.geometry, vector.geometry);
      expect(volume.order).toEqual(vector.slices.map((_, k) => `slice-${k}`));
    },
  );

  it("refuses a header of more than one volume, without reading voxels", async () => {
    const [vector] = vectors.files.filter((v) => v.name === "nifti1-qform-left-handed");
    if (!vector) throw new Error("no vector");
    // dim[0] = 4 with 2 volumes, and the voxels cut off: the header alone decides.
    const header = new Uint8Array(Buffer.from(vector.file, "base64").subarray(0, 352));
    const view = new DataView(header.buffer);
    view.setInt16(40, 4, true);
    view.setInt16(48, 2, true);
    await expect(readVolumeGeometry(header, "nifti")).rejects.toMatchObject({
      code: "unsupported",
    });
    view.setInt16(48, 1, true);
    expectGeometry(await readVolumeGeometry(header, "nifti"), vector.geometry);
  });
});
