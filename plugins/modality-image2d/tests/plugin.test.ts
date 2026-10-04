import { PluginRegistry } from "@yggdrasil/plugin-api";
import { expect, it } from "vitest";
import { image2d } from "../src/index.ts";

it("registers as ygg.image2d@1 under the public contract", () => {
  const registry = new PluginRegistry().registerModality(image2d);
  expect(registry.modality("ygg.image2d@1")).toBe(image2d);
});

it("accepts only formats of its descriptor", () => {
  const formats = image2d.descriptor.formats.map(({ id }) => id);
  expect(image2d.accept?.map(({ format }) => format)).toEqual(formats);
});
