import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROFILE, SUPPORTED_OPTIONS } from "../src/index.ts";

const plugins = new URL("../../../plugins/", import.meta.url);

describe("modality catalogs", () => {
  const offering = readdirSync(plugins)
    .filter((name) => name.startsWith("modality-"))
    .map((name) => ({
      name,
      deid: JSON.parse(readFileSync(new URL(`${name}/descriptor.json`, plugins), "utf8")).deid as
        | { profiles: string[]; options?: string[] }
        | undefined,
    }))
    .filter(({ deid }) => deid?.profiles.includes(PROFILE));

  it("offer the DICOM profile with options this library implements", () => {
    expect(offering.map(({ name }) => name).sort()).toEqual([
      "modality-image2d",
      "modality-volume",
    ]);
    for (const { deid } of offering) {
      expect(SUPPORTED_OPTIONS).toEqual(expect.arrayContaining(deid?.options ?? []));
    }
  });
});
