import { PluginRegistry } from "@yggdrasil/plugin-api";
import { expect, it } from "vitest";
import { slide } from "../src/index.ts";

it("registers as ygg.slide@1 under the public contract", () => {
  const registry = new PluginRegistry().registerModality(slide);
  expect(registry.modality("ygg.slide@1")).toBe(slide);
});

it("accepts only formats of its descriptor", () => {
  const formats = slide.descriptor.formats.map(({ id }) => id);
  expect(slide.accept?.map(({ format }) => format)).toEqual(formats);
});

it("accepts TIFF and BigTIFF files of either byte order by their first bytes", () => {
  const head = (bytes: number[]) => ({ name: "slide", size: 100, head: new Uint8Array(bytes) });
  const [tiff] = slide.accept ?? [];
  for (const bytes of [
    [0x49, 0x49, 0x2a, 0x00],
    [0x4d, 0x4d, 0x00, 0x2a],
    [0x49, 0x49, 0x2b, 0x00],
    [0x4d, 0x4d, 0x00, 0x2b],
  ]) {
    expect(tiff?.matches(head(bytes))).toBe(true);
  }
  expect(tiff?.matches(head([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
});
