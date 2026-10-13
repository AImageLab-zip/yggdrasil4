import { readFileSync } from "node:fs";
import type { ViewerAsset } from "@yggdrasil/plugin-api";
import type { ShapeLayer } from "@yggdrasil/viewer-shell";
import { describe, expect, it, vi } from "vitest";
import { slideLayer } from "../src/SlideViewer.tsx";
import { tileRef } from "../src/slide.ts";
import { slideSource } from "../src/slideSource.ts";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../deid/tests/slide/dicom/${name}`, import.meta.url)));

/** The DICOM fixture's instances as a series' assets, label and overview included. */
function dicomSeries() {
  const files = new Map<string, Uint8Array>();
  const assets: ViewerAsset[] = [];
  for (const [i, name] of ["label.dcm", "level-2.dcm", "level-0.dcm", "level-1.dcm"].entries()) {
    const bytes = fixture(name);
    const id = `asset-${i}`;
    files.set(id, bytes);
    assets.push({
      id,
      size: bytes.length,
      meta: {
        kind: "asset",
        format: "dicom",
        mediaType: "application/dicom",
        slide: {
          width: 1,
          height: 1,
          levels: [{ width: 1, height: 1, tileWidth: 1, tileHeight: 1 }],
          container: "dicom",
        },
      },
    } as ViewerAsset);
  }
  const read = vi.fn(async (id: string, start = 0, end?: number) =>
    (files.get(id) ?? new Uint8Array()).slice(start, end),
  );
  return { assets, read };
}

describe("slide sources (WP-88)", () => {
  it("builds a DICOM slide's pyramid from its instances, the largest first", async () => {
    const { assets, read } = dicomSeries();
    const source = await slideSource(assets, read);
    expect(source?.assetId).toBe("asset-2");
    expect(source?.structure).toEqual({
      width: 1024,
      height: 768,
      levels: [
        { width: 1024, height: 768, tileWidth: 256, tileHeight: 256 },
        { width: 512, height: 384, tileWidth: 256, tileHeight: 256 },
        { width: 256, height: 192, tileWidth: 256, tileHeight: 256 },
      ],
      mpp: 0.5,
      magnification: 20,
      container: "dicom",
    });
    expect(source?.background).toBe("#fff");
    const structure = source?.structure;
    if (!source || !structure) throw new Error("no source");
    const jpeg = await source.tile(0, tileRef(structure, 0, 3, 2));
    expect(jpeg?.kind).toBe("jpeg");
    // Level 1 is sparse JPEG 2000, for the DICOM image loader's codec.
    const sparse = await source.tile(0, tileRef(structure, 1, 0, 0));
    expect(sparse).toMatchObject({
      kind: "codec",
      transferSyntax: "1.2.840.10008.1.2.4.90",
      photometric: "YBR_RCT",
      columns: 256,
      rows: 256,
    });
    const raw = await source.tile(0, tileRef(structure, 2, 0, 0));
    expect(raw).toMatchObject({ kind: "raw", columns: 256, rows: 256, samples: 3 });
  });

  it("maps a plane to the overlay's frame and back", () => {
    const add = vi.fn();
    const outer = {
      shapes: [
        {
          key: "a",
          target: { kind: "series", id: "s" },
          selector: { space: "slide", plane: 2, geometry: { type: "Point", coordinates: [1, 2] } },
        },
      ],
      add,
      change: vi.fn(),
      cut: vi.fn(),
    } as unknown as ShapeLayer;
    const layer = slideLayer(outer, "s", "asset");
    expect(layer.shapes[0]?.selector).toEqual({
      space: "pixel",
      frame: 2,
      geometry: { type: "Point", coordinates: [1, 2] },
    });
    const point = { type: "Point" as const, coordinates: [5, 6] as [number, number] };
    layer.add({ kind: "series", id: "s" }, { space: "pixel", frame: 3, geometry: point });
    layer.add({ kind: "series", id: "s" }, { space: "pixel", frame: 0, geometry: point });
    expect(add.mock.calls.map(([, selector]) => selector)).toEqual([
      { space: "slide", plane: 3, geometry: point },
      { space: "slide", geometry: point },
    ]);
  });
});
