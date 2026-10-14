import { deidentifyMesh, readMesh } from "@yggdrasil/deid/mesh";
import { expect, test } from "vitest";
import { mesh } from "../src/index.ts";

test("the wizard preview's sample is an STL whose structure is the one ingest records (WP-106)", () => {
  const [series] = mesh.previewSamples?.([]) ?? [];
  const [asset] = series?.assets ?? [];
  if (!asset) throw new Error("no sample");
  const bytes = asset.bytes();
  // What the upload would write for this file.
  expect(asset.meta.mesh).toEqual(deidentifyMesh(bytes, "stl").mesh);
  const read = readMesh(bytes, "stl");
  expect(read.positions.length / 3).toBe(asset.meta.mesh?.vertices);
  expect(asset.meta.mesh?.faces).toBeGreaterThan(500);
});
