import { PluginRegistry } from "@yggdrasil/plugin-api";
import { expect, it } from "vitest";
import { volume } from "../src/index.ts";

it("registers as ygg.volume@1 under the public contract", () => {
  const registry = new PluginRegistry().registerModality(volume);
  expect(registry.modality("ygg.volume@1")).toBe(volume);
});
