import { gzipSync } from "node:zlib";
import type { ViewerAsset } from "@yggdrasil/plugin-api";
import { ORIENTATION_PHANTOM, orientationPhantom } from "@yggdrasil/scripts/synthetic";
import { describe, expect, it } from "vitest";
import { dicomVolume, splitVolumes, type Vec3, worldToIndex } from "../src/geometry.ts";
import {
  readVolumeFile,
  readVolumeGeometry,
  readVolumeLayout,
  type VolumeData,
} from "../src/volumeFile.ts";

type Dicom = NonNullable<ViewerAsset["meta"]["dicom"]>;

/** An axial instance at slice `k` (5 mm apart) with the given volume attributes. */
function instance(id: string, k: number, extra: Partial<Dicom> = {}): ViewerAsset {
  return {
    id,
    meta: {
      kind: "asset",
      format: "dicom",
      mediaType: "application/dicom",
      dicom: {
        rows: 4,
        columns: 4,
        imagePositionPatient: [0, 0, 5 * k],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        pixelSpacing: [2, 2],
        ...extra,
      },
    },
  };
}

/** `slices` instances per volume, one volume per entry of `keys`, shuffled. */
function series(keys: readonly Partial<Dicom>[], slices = 3): ViewerAsset[] {
  const assets = keys.flatMap((key, v) =>
    Array.from({ length: slices }, (_, k) => instance(`v${v}-k${k}`, k, key)),
  );
  return assets.reverse();
}

const ids = (assets: readonly ViewerAsset[]) => assets.map(({ id }) => id).sort();

describe("splitVolumes (volume-v1 §7)", () => {
  it("splits echoes, each a volume", () => {
    const volumes = splitVolumes(series([{ echoNumber: 2 }, { echoNumber: 1 }]));
    expect(volumes?.map(({ key }) => key)).toEqual([{ echoNumber: 1 }, { echoNumber: 2 }]);
    expect(ids(volumes?.[0]?.assets ?? [])).toEqual(["v1-k0", "v1-k1", "v1-k2"]);
    for (const volume of volumes ?? []) {
      const layout = dicomVolume(volume.assets);
      expect(layout.ok && layout.geometry.dimensions).toEqual([4, 4, 3]);
    }
  });

  it("splits temporal positions, and keeps only the attributes it needs", () => {
    // Echo Numbers all 1: not kept. Five phases.
    const keys = [3, 1, 2, 5, 4].map((t) => ({ echoNumber: 1, temporalPosition: t }));
    const volumes = splitVolumes(series(keys));
    expect(volumes?.map(({ key }) => key)).toEqual(
      [1, 2, 3, 4, 5].map((t) => ({ temporalPosition: t })),
    );
  });

  it("combines echoes and phases when echoes alone leave shared positions", () => {
    const keys = [1, 2].flatMap((echo) =>
      [1, 2].map((t) => ({ echoNumber: echo, temporalPosition: t })),
    );
    const volumes = splitVolumes(series(keys));
    expect(volumes?.map(({ key }) => key)).toEqual(keys);
  });

  it("splits diffusion b-values and directions, b0 without a direction first", () => {
    const keys: Partial<Dicom>[] = [
      { diffusionBValue: 1000, diffusionDirection: [0, 1, 0] },
      { diffusionBValue: 0 },
      { diffusionBValue: 1000, diffusionDirection: [1, 0, 0] },
      { diffusionBValue: 1000, diffusionDirection: [0, 0, 1] },
    ];
    const volumes = splitVolumes(series(keys));
    expect(volumes?.map(({ key }) => key)).toEqual([
      { diffusionBValue: 0 },
      { diffusionBValue: 1000, diffusionDirection: [0, 0, 1] },
      { diffusionBValue: 1000, diffusionDirection: [0, 1, 0] },
      { diffusionBValue: 1000, diffusionDirection: [1, 0, 0] },
    ]);
  });

  it("does not split one volume, nor volumes nothing tells apart", () => {
    // Different echo numbers at distinct positions: one volume.
    const one = [0, 1, 2].map((k) => instance(`k${k}`, k, { echoNumber: k + 1 }));
    expect(dicomVolume(one).ok).toBe(true);
    expect(splitVolumes(one)).toBeNull();
    // Shared positions and no distinguishing attribute.
    expect(splitVolumes(series([{}, {}]))).toBeNull();
    // An attribute that leaves positions shared within its groups.
    expect(splitVolumes(series([{ echoNumber: 1 }, { echoNumber: 1 }, { echoNumber: 2 }]))).toBe(
      null,
    );
    // Some instances lack the attribute that tells the others apart.
    expect(splitVolumes(series([{}, { echoNumber: 2 }]))).toBeNull();
  });

  it("splits cardiac phases by Trigger Time when there is no Temporal Position Identifier", () => {
    const keys = [80, 0, 40].map((triggerTime) => ({ triggerTime }));
    const volumes = splitVolumes(series(keys));
    expect(volumes?.map(({ key }) => key)).toEqual([0, 40, 80].map((t) => ({ triggerTime: t })));
    // Phases taken in separate breath holds: trigger times differ from slice to slice, so they
    // make more groups than phases, and the series stays a stack.
    const jittered = [0, 1, 2].flatMap((k) =>
      [0, 40].map((t) => instance(`k${k}-t${t}`, k, { triggerTime: t + k * 0.5 })),
    );
    expect(splitVolumes(jittered)).toBeNull();
    // Temporal Position Identifier comes first: Trigger Time is not needed then.
    const both = [1, 2].map((t) => ({ temporalPosition: t, triggerTime: 40 * t }));
    expect(splitVolumes(series(both))?.map(({ key }) => key)).toEqual([
      { temporalPosition: 1 },
      { temporalPosition: 2 },
    ]);
  });

  it("splits even when one volume is irregular; dicomVolume refuses that one", () => {
    const assets = [
      ...[0, 1, 2].map((k) => instance(`a${k}`, k, { echoNumber: 1 })),
      ...[0, 1, 3].map((k) => instance(`b${k}`, k, { echoNumber: 2 })),
    ];
    const volumes = splitVolumes(assets);
    expect(volumes).toHaveLength(2);
    expect(dicomVolume(volumes?.[0]?.assets ?? []).ok).toBe(true);
    expect(dicomVolume(volumes?.[1]?.assets ?? [])).toEqual({ ok: false, reason: "irregular" });
  });
});

/** The voxel value of a read volume at an LPS position. */
function valueAt({ geometry, scalars }: VolumeData, world: Vec3): number {
  const [i, j, k] = worldToIndex(geometry, world).map(Math.round) as [number, number, number];
  const [nx, ny] = geometry.dimensions;
  return scalars[i + nx * (j + ny * k)] ?? Number.NaN;
}

describe("4D NIfTI (volume-v1 §7)", () => {
  const file = orientationPhantom("sform-las", 3);

  it("reads each volume on the same geometry", async () => {
    for (const bytes of [file, gzipSync(file)]) {
      const first = await readVolumeFile(bytes, "nifti");
      expect(first.volumes).toBe(3);
      expect(first.geometry.dimensions).toEqual([41, 37, 33]);
      for (const t of [0, 1, 2]) {
        const volume = await readVolumeFile(bytes, "nifti", { volume: t });
        expect(volume.geometry).toEqual(first.geometry);
        expect(valueAt(volume, [-35, 0, 0])).toBe(ORIENTATION_PHANTOM.right * (t + 1));
        expect(valueAt(volume, [0, 0, 35])).toBe(ORIENTATION_PHANTOM.superior * (t + 1));
      }
    }
  });

  it("gives the volume count from the header; readVolumeGeometry still wants one volume", async () => {
    const layout = await readVolumeLayout(gzipSync(file), "nifti");
    expect(layout.volumes).toBe(3);
    expect(layout.geometry).toEqual((await readVolumeFile(file, "nifti")).geometry);
    expect(await readVolumeLayout(orientationPhantom("sform-las"), "nifti")).toMatchObject({
      volumes: 1,
    });
    await expect(readVolumeGeometry(file, "nifti")).rejects.toMatchObject({
      code: "unsupported",
    });
  });

  it("refuses a volume the file does not hold, and a truncated last volume", async () => {
    await expect(readVolumeFile(file, "nifti", { volume: 3 })).rejects.toMatchObject({
      code: "format",
    });
    await expect(
      readVolumeFile(file.subarray(0, file.length - 10), "nifti", { volume: 2 }),
    ).rejects.toMatchObject({ code: "format" });
    // The volumes before the cut still read.
    const cut = await readVolumeFile(file.subarray(0, file.length - 10), "nifti", { volume: 1 });
    expect(valueAt(cut, [-35, 0, 0])).toBe(ORIENTATION_PHANTOM.right * 2);
  });

  it("inflates no further than the volume read", async () => {
    // A gzip stream whose last volume is garbage past the declared size still reads volume 0.
    const longer = new Uint8Array(file.length + 4 * 1024 * 1024);
    longer.set(file);
    expect((await readVolumeFile(gzipSync(longer), "nifti")).volumes).toBe(3);
    // Its last volume needs the whole stream, which inflates past what the header declares.
    await expect(readVolumeFile(gzipSync(longer), "nifti", { volume: 2 })).rejects.toMatchObject({
      code: "format",
    });
  });
});

/** An attached NRRD of int16 voxels `values` (file order) with the given axes. */
function nrrd(sizes: number[], directions: string, values: number[], encoding = "raw") {
  const voxels = new Uint8Array(new Int16Array(values).buffer);
  const data = encoding === "gzip" ? gzipSync(voxels) : voxels;
  const header = new TextEncoder().encode(
    [
      "NRRD0004",
      "type: short",
      `dimension: ${sizes.length}`,
      "space: left-posterior-superior",
      `sizes: ${sizes.join(" ")}`,
      `space directions: ${directions}`,
      "endian: little",
      `encoding: ${encoding}`,
      "space origin: (1,2,3)",
      "",
      "",
    ].join("\n"),
  );
  const out = new Uint8Array(header.length + data.length);
  out.set(header);
  out.set(data, header.length);
  return out;
}

describe("4D NRRD (volume-v1 §7)", () => {
  const axes = "(2,0,0) (0,3,0) (0,0,4)";
  const n = 4 * 3 * 2;
  /** Voxel v of volume t holds 100 t + v. */
  const value = (t: number, v: number) => 100 * t + v;
  const range = (count: number) => Array.from({ length: count }, (_, i) => i);
  const last = range(3).flatMap((t) => range(n).map((v) => value(t, v)));
  const first = range(n).flatMap((v) => range(3).map((t) => value(t, v)));

  it("reads each volume along a last or first non-spatial axis", async () => {
    for (const encoding of ["raw", "gzip"]) {
      for (const file of [
        nrrd([4, 3, 2, 3], `${axes} none`, last, encoding),
        nrrd([3, 4, 3, 2], `none ${axes}`, first, encoding),
      ]) {
        const layout = await readVolumeLayout(file, "nrrd");
        expect(layout.volumes).toBe(3);
        expect(layout.geometry.dimensions).toEqual([4, 3, 2]);
        expect(layout.geometry.origin).toEqual([1, 2, 3]);
        for (const t of [0, 1, 2]) {
          const volume = await readVolumeFile(file, "nrrd", { volume: t });
          expect(volume.volumes).toBe(3);
          expect(Array.from(volume.scalars)).toEqual(range(n).map((v) => value(t, v)));
        }
        await expect(readVolumeFile(file, "nrrd", { volume: 3 })).rejects.toMatchObject({
          code: "format",
        });
      }
    }
  });

  it("refuses a non-spatial axis in the middle, or two", async () => {
    const zeros = Array.from({ length: n * 3 }, () => 0);
    for (const file of [
      nrrd([4, 3, 3, 2], "(2,0,0) none (0,3,0) (0,0,4)", zeros),
      nrrd([3, 4, 3, 2], "none none (0,3,0) (0,0,4)", zeros),
      nrrd([4, 3, 2], "(2,0,0) (0,3,0) none", zeros),
    ]) {
      await expect(readVolumeLayout(file, "nrrd")).rejects.toMatchObject({ code: "unsupported" });
    }
  });
});
