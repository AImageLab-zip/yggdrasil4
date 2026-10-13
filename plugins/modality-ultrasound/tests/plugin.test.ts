import { PluginRegistry } from "@yggdrasil/plugin-api";
import { expect, it } from "vitest";
import { ultrasound } from "../src/index.ts";

it("registers as ygg.ultrasound@1 under the public contract", () => {
  const registry = new PluginRegistry().registerModality(ultrasound);
  expect(registry.modality("ygg.ultrasound@1")).toBe(ultrasound);
});

it("accepts only formats of its descriptor", () => {
  const formats = ultrasound.descriptor.formats.map(({ id }) => id);
  expect(ultrasound.accept?.map(({ format }) => format)).toEqual(formats);
});

it("places annotations in media time, so its masks are one per frame", () => {
  expect(ultrasound.descriptor.coordinateSpaces).toEqual(["pixel", "media-time"]);
  expect(ultrasound.descriptor.layouts).toEqual(["cine"]);
});
