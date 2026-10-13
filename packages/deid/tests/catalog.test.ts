import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FILE_PROFILES, PROFILE, SUPPORTED_OPTIONS } from "../src/index.ts";

const plugins = new URL("../../../plugins/", import.meta.url);

describe("modality catalogs", () => {
  const descriptors = readdirSync(plugins)
    .filter((name) => name.startsWith("modality-"))
    .map((name) => ({
      name,
      deid: JSON.parse(readFileSync(new URL(`${name}/descriptor.json`, plugins), "utf8")).deid as
        | { profiles: string[]; options?: string[] }
        | undefined,
    }));
  const offering = descriptors.filter(({ deid }) => deid?.profiles.includes(PROFILE));

  it("offer the DICOM profile with options this library implements", () => {
    expect(offering.map(({ name }) => name).sort()).toEqual([
      "modality-image2d",
      "modality-signal",
      "modality-slide",
      "modality-ultrasound",
      "modality-volume",
    ]);
    for (const { deid } of offering) {
      expect(SUPPORTED_OPTIONS).toEqual(expect.arrayContaining(deid?.options ?? []));
    }
  });

  it("offer only profiles this library implements", () => {
    const implemented: readonly string[] = [PROFILE, ...FILE_PROFILES];
    for (const { deid } of descriptors) {
      for (const profile of deid?.profiles ?? []) expect(implemented).toContain(profile);
    }
  });
});
