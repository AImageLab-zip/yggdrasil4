import { inflateSync } from "node:zlib";
import { expect, test } from "vitest";
import { image2d } from "../src/index.ts";
import { SAMPLE_PHOTO, samplePhoto } from "../src/sample.ts";

test("the wizard preview's sample photo is a valid RGB PNG (WP-73, WP-106)", () => {
  const png = samplePhoto();
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(png.buffer);
  expect(view.getUint32(16)).toBe(SAMPLE_PHOTO.width);
  expect(view.getUint32(20)).toBe(SAMPLE_PHOTO.height);
  const idat = view.getUint32(33);
  const raw = inflateSync(png.subarray(41, 41 + idat));
  expect(raw.length).toBe(SAMPLE_PHOTO.height * (1 + SAMPLE_PHOTO.width * 3));
  const [series] = image2d.previewSamples?.([]) ?? [];
  expect(series?.assets[0]?.meta).toMatchObject({ format: "png", image: SAMPLE_PHOTO });
});
