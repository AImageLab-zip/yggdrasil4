/**
 * Labelmap files (volume-v1 §6): a mask painted on a DICOM series' canonical geometry is written
 * as NIfTI whose voxels land exactly on the series' pixels, read by the §4 rules any processor
 * uses; readers refuse masks that do not lie on the target's geometry.
 */
import type { ViewerAsset } from "@yggdrasil/plugin-api";
import { type CtPlane, ctPosition, orientationPhantom } from "@yggdrasil/scripts/synthetic";
import type { VolumeGeometry } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { dicomVolume, indexToWorld, type Vec3 } from "../src/geometry.ts";
import {
  assetPixelGeometry,
  LabelmapFileError,
  labelmapNifti,
  pixelGeometry,
  quaternionOf,
  readLabelmap,
  sameGeometry,
  writeLabelmap,
} from "../src/labelmapFile.ts";
import { readVolumeFile } from "../src/volumeFile.ts";

const SIZE = 8;
const SLICES = 6;

type Dicom = NonNullable<ViewerAsset["meta"]["dicom"]>;

/** A shuffled DICOM series whose pixel (x, y) of slice s lies at `position(x, y, s)`. */
function series(position: (x: number, y: number, slice: number) => Vec3): ViewerAsset[] {
  return [3, 0, 5, 1, 4, 2].map((slice): ViewerAsset => {
    const first = position(0, 0, slice);
    const right = position(1, 0, slice);
    const down = position(0, 1, slice);
    const iop = [...right, ...down].map((v, i) => (v - (first[i % 3] ?? 0)) / 4);
    const dicom: Dicom = {
      rows: SIZE,
      columns: SIZE,
      imagePositionPatient: [...first],
      imageOrientationPatient: iop as [number, number, number, number, number, number],
      pixelSpacing: [4, 4],
      instanceNumber: 6 - slice,
    };
    return {
      id: `slice-${slice}`,
      meta: { kind: "asset", format: "dicom", mediaType: "application/dicom", dicom },
    };
  });
}

const planar = (plane: CtPlane) => (x: number, y: number, slice: number) =>
  ctPosition(x, y, slice, { size: SIZE, slices: SLICES, plane });

/** An oblique acquisition: the axial grid turned 30° about the patient's z and 20° about x. */
function oblique(x: number, y: number, slice: number): Vec3 {
  const [u, v, w] = ctPosition(x, y, slice, { size: SIZE, slices: SLICES, plane: "axial" });
  const [cz, sz, cx, sx] = [Math.cos(0.52), Math.sin(0.52), Math.cos(0.35), Math.sin(0.35)];
  const turned: Vec3 = [u * cz - v * sz, u * sz + v * cz, w];
  return [turned[0], turned[1] * cx - turned[2] * sx, turned[1] * sx + turned[2] * cx];
}

/** Marked pixels: column, row, slice (in position order) and the label value painted there. */
const MARKS: [number, number, number, number][] = [
  [0, 0, 0, 1],
  [7, 3, 5, 2],
  [2, 6, 1, 3],
  [5, 5, 4, 1],
];

function painted(geometry: VolumeGeometry) {
  const [I, J, K] = geometry.dimensions;
  const voxels = new Uint8Array(I * J * K);
  for (const [i, j, k, value] of MARKS) voxels[i + I * (j + J * k)] = value;
  return voxels;
}

const close = (actual: readonly number[], expected: readonly number[], digits = 3) =>
  expected.forEach((value, i) => {
    expect(actual[i]).toBeCloseTo(value, digits);
  });

describe("labelmaps on DICOM geometry (volume-v1 §6)", () => {
  it.each([
    ["axial", planar("axial")],
    ["coronal", planar("coronal")],
    ["sagittal", planar("sagittal")],
    ["oblique", oblique],
  ] as const)("a %s series: each mask voxel lies on its DICOM pixel", async (_, position) => {
    const volume = dicomVolume(series(position));
    if (!volume.ok) throw new Error(volume.reason);
    const { geometry } = volume;
    const file = await writeLabelmap({ geometry, voxels: painted(geometry) });
    expect([file[0], file[1]]).toEqual([0x1f, 0x8b]);

    // Read as any NIfTI reader does (§4: the sform's RAS affine), not through our own writer.
    const read = await readVolumeFile(file, "nifti");
    expect(read.geometry.dimensions).toEqual([SIZE, SIZE, SLICES]);
    expect(read.scalars).toBeInstanceOf(Uint8Array);
    const [I, J] = read.geometry.dimensions;
    let labelled = 0;
    read.scalars.forEach((value) => {
      if (value !== 0) labelled++;
    });
    expect(labelled).toBe(MARKS.length);
    for (const [i, j, k, value] of MARKS) {
      expect(read.scalars[i + I * (j + J * k)]).toBe(value);
      // The pixel's position as the DICOM attributes put it: IPP + column and row steps.
      close(indexToWorld(read.geometry, [i, j, k]), position(i, j, k));
    }
    expect(sameGeometry(geometry, read.geometry)).toBe(true);
    const back = await readLabelmap(file, geometry);
    expect([...back.voxels]).toEqual([...painted(geometry)]);
  });

  it("writes the §6 header: uint8, both transforms, millimetres, empty text fields", () => {
    const volume = dicomVolume(series(oblique));
    if (!volume.ok) throw new Error(volume.reason);
    const nifti = labelmapNifti({ geometry: volume.geometry, voxels: painted(volume.geometry) });
    const view = new DataView(nifti.buffer);
    expect(view.getInt32(0, true)).toBe(348);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((i) => view.getInt16(40 + 2 * i, true))).toEqual([
      3,
      SIZE,
      SIZE,
      SLICES,
      1,
      1,
      1,
      1,
    ]);
    expect(view.getInt16(70, true)).toBe(2);
    expect(view.getInt16(252, true)).toBe(1);
    expect(view.getInt16(254, true)).toBe(1);
    expect(view.getUint8(123)).toBe(2);
    expect(view.getFloat32(112, true)).toBe(1);
    expect(view.getFloat32(116, true)).toBe(0);
    close(
      [1, 2, 3].map((i) => view.getFloat32(76 + 4 * i, true)),
      [4, 4, 5],
    );
    expect(nifti.subarray(148, 252).every((byte) => byte === 0)).toBe(true);
    expect(nifti.subarray(328, 344).every((byte) => byte === 0)).toBe(true);
    expect([...nifti.subarray(344, 348)]).toEqual([0x6e, 0x2b, 0x31, 0]);
  });

  it("gives the same geometry through the qform alone, left-handed geometries included", async () => {
    const phantom = await readVolumeFile(orientationPhantom("sform-las"), "nifti");
    const dicom = dicomVolume(series(oblique));
    if (!dicom.ok) throw new Error(dicom.reason);
    for (const geometry of [phantom.geometry, dicom.geometry]) {
      const [I, J, K] = geometry.dimensions;
      const nifti = labelmapNifti({ geometry, voxels: new Uint8Array(I * J * K) });
      new DataView(nifti.buffer).setInt16(254, 0, true);
      const read = await readVolumeFile(nifti, "nifti");
      expect(sameGeometry(geometry, read.geometry)).toBe(true);
    }
    expect(
      quaternionOf(phantom.geometry.direction.map(([x, y, z]) => [-x, -y, z]) as never).qfac,
    ).toBe(-1);
  });

  it("round-trips uint16 masks", async () => {
    const dicom = dicomVolume(series(planar("axial")));
    if (!dicom.ok) throw new Error(dicom.reason);
    const [I, J, K] = dicom.geometry.dimensions;
    const voxels = new Uint16Array(I * J * K);
    voxels[17] = 300;
    const back = await readLabelmap(await writeLabelmap({ geometry: dicom.geometry, voxels }));
    expect(back.voxels).toBeInstanceOf(Uint16Array);
    expect(back.voxels[17]).toBe(300);
  });

  it("refuses masks off the target's geometry, of other types, or not NIfTI", async () => {
    const dicom = dicomVolume(series(planar("sagittal")));
    if (!dicom.ok) throw new Error(dicom.reason);
    const { geometry } = dicom;
    const file = await writeLabelmap({ geometry, voxels: painted(geometry) });
    const code = (promise: Promise<unknown>) =>
      promise.then(
        () => "ok",
        (error: unknown) => (error instanceof LabelmapFileError ? error.code : String(error)),
      );
    const shifted = {
      ...geometry,
      origin: [geometry.origin[0] + 0.1, geometry.origin[1], geometry.origin[2]],
    };
    expect(await code(readLabelmap(file, shifted as VolumeGeometry))).toBe("geometry");
    const smaller = { ...geometry, dimensions: [SIZE, SIZE, SLICES - 1] };
    expect(await code(readLabelmap(file, smaller as VolumeGeometry))).toBe("geometry");
    const turned = {
      ...geometry,
      direction: [geometry.direction[1], geometry.direction[0], geometry.direction[2]],
    };
    expect(await code(readLabelmap(file, turned as VolumeGeometry))).toBe("geometry");
    // Within ε_mm: still the same geometry.
    const nudged = {
      ...geometry,
      origin: [geometry.origin[0] + 0.005, geometry.origin[1], geometry.origin[2]],
    };
    expect(await code(readLabelmap(file, nudged as VolumeGeometry))).toBe("ok");
    const int16 = labelmapNifti({ geometry, voxels: painted(geometry) });
    new DataView(int16.buffer).setInt16(70, 256, true);
    expect(await code(readLabelmap(int16))).toBe("datatype");
    expect(await code(readLabelmap(new Uint8Array(20)))).toBe("format");
  });
});

describe("2D masks on an image's pixel grid (volume-v1 §6, 2D targets)", () => {
  // A 7 × 5 picture: pixel [x, y] is voxel x + 7·y.
  const grid = pixelGeometry(7, 5);
  const code = (promise: Promise<unknown>) =>
    promise.then(
      () => "ok",
      (error: unknown) => (error instanceof LabelmapFileError ? error.code : String(error)),
    );

  it("takes the grid from the asset's metadata, DICOM or picture, before EXIF orientation", () => {
    expect(assetPixelGeometry({ kind: "asset", format: "png", mediaType: "image/png" })).toBeNull();
    expect(
      assetPixelGeometry({
        kind: "asset",
        format: "jpeg",
        mediaType: "image/jpeg",
        image: { width: 7, height: 5, orientation: 6 },
      }),
    ).toEqual(grid);
    expect(
      assetPixelGeometry({
        kind: "asset",
        format: "dicom",
        mediaType: "application/dicom",
        dicom: { columns: 7, rows: 5, pixelSpacing: [0.2, 0.2] },
      }),
    ).toEqual(grid);
  });

  it("round-trips a mask through write and read with the image's pixel grid", async () => {
    const voxels = new Uint8Array(7 * 5);
    voxels[3 + 7 * 2] = 1; // pixel [3, 2]
    voxels[6 + 7 * 4] = 2; // the bottom-right pixel
    const file = await writeLabelmap({ geometry: grid, voxels });
    const nifti = labelmapNifti({ geometry: grid, voxels });
    const view = new DataView(nifti.buffer);
    expect([0, 1, 2, 3].map((i) => view.getInt16(40 + 2 * i, true))).toEqual([3, 7, 5, 1]);
    // RAS affine diag(−1, −1, 1), zero offset, unit spacing.
    close(
      [0, 1, 2, 3].map((i) => view.getFloat32(280 + 4 * i, true)),
      [-1, 0, 0, 0],
    );
    close(
      [0, 1, 2, 3].map((i) => view.getFloat32(296 + 4 * i, true)),
      [0, -1, 0, 0],
    );
    close(
      [1, 2, 3].map((i) => view.getFloat32(76 + 4 * i, true)),
      [1, 1, 1],
    );
    const back = await readLabelmap(file, grid);
    expect(back.geometry).toEqual(grid);
    expect([...back.voxels]).toEqual([...voxels]);
    // A generic reader (§4) finds the same grid.
    const read = await readVolumeFile(file, "nifti");
    expect(sameGeometry(grid, read.geometry)).toBe(true);
  });

  it("refuses a mask whose grid does not match the image", async () => {
    const file = await writeLabelmap({ geometry: grid, voxels: new Uint8Array(7 * 5) });
    expect(await code(readLabelmap(file, pixelGeometry(5, 7)))).toBe("geometry");
    expect(await code(readLabelmap(file, pixelGeometry(7, 6)))).toBe("geometry");
    // Two frames' worth (K = 2) is not one frame's mask.
    const deep = await writeLabelmap({
      geometry: { ...grid, dimensions: [7, 5, 2] },
      voxels: new Uint8Array(7 * 5 * 2),
    });
    expect(await code(readLabelmap(deep, grid))).toBe("geometry");
    // The right size with millimetre spacing (a radiograph's) is not the pixel grid either.
    const spaced = await writeLabelmap({
      geometry: { ...grid, spacing: [0.2, 0.2, 1] },
      voxels: new Uint8Array(7 * 5),
    });
    expect(await code(readLabelmap(spaced, grid))).toBe("geometry");
  });
});
