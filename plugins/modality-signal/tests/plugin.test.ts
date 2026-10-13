import { PluginRegistry } from "@yggdrasil/plugin-api";
import { expect, it } from "vitest";
import { signal } from "../src/index.ts";

it("registers as ygg.signal@1 under the public contract", () => {
  const registry = new PluginRegistry().registerModality(signal);
  expect(registry.modality("ygg.signal@1")).toBe(signal);
});

it("accepts only formats of its descriptor", () => {
  const formats = signal.descriptor.formats.map(({ id }) => id);
  expect(signal.accept?.map(({ format }) => format)).toEqual(formats);
});

it("takes EDF and BDF by their first bytes and WFDB files by name", () => {
  const probe = (name: string, head: Uint8Array | string) => ({
    name,
    size: 1000,
    head: typeof head === "string" ? new TextEncoder().encode(head) : head,
  });
  const [, edf, wfdb] = signal.accept ?? [];
  expect(edf?.matches(probe("night.bin", "0       Rossi"))).toBe(true);
  expect(
    edf?.matches(
      probe("night.bdf", new Uint8Array([0xff, 0x42, 0x49, 0x4f, 0x53, 0x45, 0x4d, 0x49])),
    ),
  ).toBe(true);
  expect(edf?.matches(probe("night.edf", "1       "))).toBe(false);
  expect(wfdb?.matches(probe("100.hea", "100 2 360"))).toBe(true);
  expect(wfdb?.matches(probe("100.DAT", "\0\0"))).toBe(true);
  expect(wfdb?.matches(probe("100.atr", "\0\0"))).toBe(false);
});

it("shows recordings in the waveform viewer, annotated in signal time", () => {
  expect(signal.descriptor.coordinateSpaces).toEqual(["signal"]);
  expect(Object.keys(signal.viewers ?? {})).toEqual(["waveform"]);
});
