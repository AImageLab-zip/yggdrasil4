/**
 * The mesh plugin's sample for the wizard's workspace preview (WP-106): a synthetic ellipsoid as
 * a binary STL, made in the page. Its vertices are numbered as an STL's first appearances give
 * them (`entity-meta-v1` `mesh`), so landmarks drawn on it name them as on an uploaded STL.
 */
import type { PreviewSeries } from "@yggdrasil/plugin-api";

/** The ellipsoid: semi-axes in millimetres, and how finely it is cut. */
export const SAMPLE_MESH = { radii: [30, 20, 14], rings: 16, segments: 24 } as const;

/** Its distinct vertices (poles once, in order of first appearance) and triangles. */
export function sampleMesh(): { positions: number[][]; faces: number[][] } {
  const { radii, rings, segments } = SAMPLE_MESH;
  const at = (ring: number, segment: number): number[] => {
    const polar = (Math.PI * ring) / rings;
    const azimuth = (2 * Math.PI * (segment % segments)) / segments;
    // A dent on one side, so the shape has an orientation to see.
    const dent = 1 - 0.12 * Math.exp(-((polar - 1.2) ** 2 + (azimuth - 0.8) ** 2) * 6);
    return [
      radii[0] * dent * Math.sin(polar) * Math.cos(azimuth),
      radii[1] * dent * Math.cos(polar),
      radii[2] * dent * Math.sin(polar) * Math.sin(azimuth),
    ].map((value) => Math.fround(value === 0 ? 0 : value));
  };
  const triangles: number[][][] = [];
  for (let ring = 0; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const a = at(ring, segment);
      const b = at(ring, segment + 1);
      const c = at(ring + 1, segment);
      const d = at(ring + 1, segment + 1);
      if (ring > 0) triangles.push([a, b, c]);
      if (ring < rings - 1) triangles.push([b, d, c]);
    }
  }
  const positions: number[][] = [];
  const index = new Map<string, number>();
  const faces = triangles.map((corners) =>
    corners.map((corner) => {
      const key = corner.map((value) => (Object.is(value, -0) ? 0 : value)).join(",");
      let found = index.get(key);
      if (found === undefined) {
        found = positions.length;
        index.set(key, found);
        positions.push(corner);
      }
      return found;
    }),
  );
  return { positions, faces };
}

/** The ellipsoid as a binary STL (an empty header, zero normals). */
export function sampleStl(): Uint8Array<ArrayBuffer> {
  const { positions, faces } = sampleMesh();
  const bytes = new Uint8Array(84 + faces.length * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, faces.length, true);
  faces.forEach((corners, t) => {
    corners.forEach((vertex, c) => {
      (positions[vertex] ?? []).forEach((value, axis) => {
        view.setFloat32(84 + t * 50 + 12 + c * 12 + axis * 4, value, true);
      });
    });
  });
  return bytes;
}

/** One series holding the ellipsoid, with the structure ingest would record. */
export function meshSamples(): PreviewSeries[] {
  const { positions, faces } = sampleMesh();
  const along = (axis: number, pick: (a: number, b: number) => number) =>
    positions.reduce((best, p) => pick(best, p[axis] ?? 0), positions[0]?.[axis] ?? 0);
  const bound = (pick: (a: number, b: number) => number): [number, number, number] => [
    along(0, pick),
    along(1, pick),
    along(2, pick),
  ];
  return [
    {
      key: "ellipsoid",
      assets: [
        {
          key: "ellipsoid",
          meta: {
            kind: "asset",
            format: "stl",
            mediaType: "model/stl",
            mesh: {
              vertices: positions.length,
              faces: faces.length,
              min: bound(Math.min),
              max: bound(Math.max),
              encoding: "binary",
            },
          },
          bytes: sampleStl,
        },
      ],
    },
  ];
}
