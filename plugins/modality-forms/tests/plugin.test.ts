import { PluginRegistry } from "@yggdrasil/plugin-api";
import { expect, it } from "vitest";
import { forms } from "../src/index.ts";

it("registers as ygg.forms@1 under the public contract", () => {
  const registry = new PluginRegistry().registerModality(forms);
  expect(registry.modality("ygg.forms@1")).toBe(forms);
});
