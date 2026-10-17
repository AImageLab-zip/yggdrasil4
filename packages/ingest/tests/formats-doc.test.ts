import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FileFormat } from "../src/accept.ts";

/** Every format ingest recognises: the type fails to check until a new one is listed here. */
const FORMATS: Readonly<Record<FileFormat, true>> = {
  dicom: true,
  nifti: true,
  nrrd: true,
  png: true,
  jpeg: true,
  heic: true,
  mp4: true,
  webm: true,
  tiff: true,
  stl: true,
  ply: true,
  obj: true,
  edf: true,
  wfdb: true,
};

const PAGES = ["docs/formats.md", "it/docs/formats.md"];

/** The format IDs of a page's formats table (its first section): each row's second cell. */
function documented(page: string): string[] {
  const url = new URL(`../../../apps/landing/src/content/docs/${page}`, import.meta.url);
  const section = readFileSync(url, "utf8").split("\n## ")[1] ?? "";
  return section
    .split("\n")
    .flatMap((line) => /^\| [^|]+ \| `([a-z0-9]+)` \|/.exec(line)?.[1] ?? []);
}

describe("the Supported formats page", () => {
  for (const page of PAGES) {
    it(`lists exactly the formats ingest recognises (${page})`, () => {
      expect(documented(page).sort()).toEqual(Object.keys(FORMATS).sort());
    });
  }
});
