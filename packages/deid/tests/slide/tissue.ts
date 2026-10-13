/** The synthetic tissue the slide fixtures show (`make-fixtures.ts`, `make-dicom-fixtures.ts`). */

export const W = 1024;
export const H = 768;

/** Level 0's pixels: tissue blobs and nuclei on a white background, RGB. */
export function tissue(): Uint8Array {
  const out = new Uint8Array(W * H * 3);
  const blobs = [
    [300, 250, 210],
    [650, 450, 260],
    [850, 200, 130],
    [200, 600, 150],
  ] as const;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 246;
      let g = 244;
      let b = 247;
      for (const [cx, cy, radius] of blobs) {
        const d = Math.hypot(x - cx, y - cy) / radius;
        if (d < 1) {
          const ripple = 0.5 + 0.5 * Math.sin(x / 23 + y / 31);
          r = 232 - 20 * ripple;
          g = 160 - 40 * ripple;
          b = 190 - 20 * ripple;
          // Nuclei: small purple dots on a lattice.
          if (
            (x % 40) ** 2 + (y % 40) ** 2 < 49 ||
            ((x + 20) % 40) ** 2 + ((y + 20) % 40) ** 2 < 36
          ) {
            r = 92;
            g = 54;
            b = 140;
          }
        }
      }
      // A ruler line along the top, every 256 pixels a tick, to tell tiles apart.
      if (y < 6 && x % 256 < 128) [r, g, b] = [40, 40, 40];
      const at = (y * W + x) * 3;
      out[at] = r;
      out[at + 1] = g;
      out[at + 2] = b;
    }
  }
  return out;
}

export function halve(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const w = width / 2;
  const h = height / 2;
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        const p = (yy: number, xx: number) => pixels[(yy * width + xx) * 3 + c] ?? 0;
        out[(y * w + x) * 3 + c] = Math.round(
          (p(2 * y, 2 * x) + p(2 * y, 2 * x + 1) + p(2 * y + 1, 2 * x) + p(2 * y + 1, 2 * x + 1)) /
            4,
        );
      }
    }
  }
  return out;
}
