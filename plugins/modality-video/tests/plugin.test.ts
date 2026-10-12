import { PluginRegistry } from "@yggdrasil/plugin-api";
import { expect, it } from "vitest";
import { video } from "../src/index.ts";

it("registers as ygg.video@1 under the public contract", () => {
  const registry = new PluginRegistry().registerModality(video);
  expect(registry.modality("ygg.video@1")).toBe(video);
});

it("accepts only formats of its descriptor", () => {
  const formats = video.descriptor.formats.map(({ id }) => id);
  expect(video.accept?.map(({ format }) => format)).toEqual(formats);
});

it("accepts MP4 and WebM files by their first bytes", () => {
  const head = (bytes: number[]) => ({ name: "clip", size: 100, head: new Uint8Array(bytes) });
  const [mp4, webm] = video.accept ?? [];
  expect(mp4?.matches(head([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]))).toBe(true);
  expect(webm?.matches(head([0x1a, 0x45, 0xdf, 0xa3]))).toBe(true);
  expect(mp4?.matches(head([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]))).toBe(false);
});
