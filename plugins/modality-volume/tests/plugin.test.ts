import { PluginRegistry } from "@yggdrasil/plugin-api";
import { expect, it } from "vitest";
import { volume } from "../src/index.ts";

it("registers as ygg.volume@1 under the public contract", () => {
  const registry = new PluginRegistry().registerModality(volume);
  expect(registry.modality("ygg.volume@1")).toBe(volume);
});

it("offers the stack layout for DICOM series only", () => {
  const series = (...formats: string[]) =>
    formats.map((format, i) => ({
      id: `a${i}`,
      meta: { kind: "asset" as const, format, mediaType: "application/octet-stream" },
    }));
  expect(volume.layoutsFor?.(series("dicom", "dicom"))).toEqual([
    "mpr",
    "stack",
    "plane",
    "mpr-3d",
    "3d",
  ]);
  for (const format of ["nifti", "nrrd"]) {
    expect(volume.layoutsFor?.(series(format))).toEqual(["mpr", "plane", "mpr-3d", "3d"]);
  }
});

it("has a viewer for every layout it declares", () => {
  for (const layout of volume.descriptor.layouts ?? []) {
    expect(volume.viewers?.[layout], layout).toBeDefined();
  }
});

it("accepts only formats of its descriptor", () => {
  const formats = volume.descriptor.formats.map(({ id }) => id);
  expect(volume.accept?.map(({ format }) => format)).toEqual(formats);
});
