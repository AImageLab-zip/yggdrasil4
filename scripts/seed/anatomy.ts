/**
 * Synthetic anatomy for the landing page's pictures (WP-109): a contrast-enhanced chest and upper
 * abdomen CT, a brain MR study of four sequences with a tumour, and a clinical photo of a pigmented skin lesion. Every value is computed from simple
 * shapes and deterministic noise: no real patient data is involved, and the same call gives the
 * same pixels.
 *
 * Coordinates are millimetres in DICOM's patient space (LPS): x toward the patient's left, y
 * toward the back, z toward the head.
 */
import { type CtSeries, ctSeries, synthPng } from "./synthetic.ts";

// --- Helpers -----------------------------------------------------------------------------------

/** A seeded PRNG (mulberry32), so the pictures are reproducible. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A standard normal sample from `rand` (Box–Muller). */
function gaussian(rand: () => number): number {
  return Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
}

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177) ^ seed;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const fade = (t: number) => t * t * (3 - 2 * t);

/** Smooth value noise in [-1, 1] with features about one unit apart. */
function noise3(x: number, y: number, z: number, seed = 0): number {
  const [xi, yi, zi] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const [u, v, w] = [fade(x - xi), fade(y - yi), fade(z - zi)];
  let total = 0;
  for (let dz = 0; dz < 2; dz++) {
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const weight = (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
        total += weight * hash3(xi + dx, yi + dy, zi + dz, seed);
      }
    }
  }
  return total * 2 - 1;
}

/** Three octaves of {@link noise3}. */
function fbm(x: number, y: number, z: number, seed = 0): number {
  return (
    0.57 * noise3(x, y, z, seed) +
    0.29 * noise3(2 * x, 2 * y, 2 * z, seed + 1) +
    0.14 * noise3(4 * x, 4 * y, 4 * z, seed + 2)
  );
}

/** Coverage (0–1) of a shape at signed distance `d` (mm, negative inside), about 1 mm soft. */
const inside = (d: number) => Math.min(1, Math.max(0, 0.5 - d / 1.2));

/** Approximate signed distance (mm) to an ellipse of radii a, b centred on (cx, cy). */
function ellipse(x: number, y: number, cx: number, cy: number, a: number, b: number): number {
  return (Math.hypot((x - cx) / a, (y - cy) / b) - 1) * Math.min(a, b);
}

/** Approximate signed distance (mm) to an ellipsoid. */
function ellipsoid(
  p: readonly [number, number, number],
  c: readonly [number, number, number],
  r: readonly [number, number, number],
): number {
  const q = Math.hypot((p[0] - c[0]) / r[0], (p[1] - c[1]) / r[1], (p[2] - c[2]) / r[2]);
  return (q - 1) * Math.min(r[0], r[1], r[2]);
}

type Point = readonly [number, number, number];

/** Signed distance (mm) to a tube along `points` of radius `radius`. */
function tube(p: Point, points: readonly Point[], radius: number): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    const [abx, aby, abz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [apx, apy, apz] = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const length2 = abx * abx + aby * aby + abz * abz;
    const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / length2));
    best = Math.min(best, Math.hypot(apx - t * abx, apy - t * aby, apz - t * abz));
  }
  return best - radius;
}

const smooth = (edge0: number, edge1: number, x: number) =>
  fade(Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0))));

// --- Chest and abdomen CT -----------------------------------------------------------------------

/** The CT's grid: 256 × 256 pixels of 1.6 mm and 128 slices 3 mm apart, centred on the origin. */
export const CHEST_CT = { size: 256, slices: 128, spacing: 1.6, thickness: 3 } as const;

/** A segment of a vessel tree: from `a` to `b`, `radius` mm. */
interface Branch {
  readonly a: Point;
  readonly b: Point;
  readonly radius: number;
  /** Its bounds with a margin: x, y and z, lowest then highest. */
  readonly box: readonly [number, number, number, number, number, number];
}

/** Pulmonary vessels: a few generations branching from each hilum toward the lung's edges. */
function lungVessels(): Branch[] {
  const rand = random(7);
  const branches: Branch[] = [];
  const grow = (from: Point, direction: Point, length: number, radius: number, depth: number) => {
    const to: Point = [
      from[0] + direction[0] * length,
      from[1] + direction[1] * length,
      from[2] + direction[2] * length,
    ];
    const margin = radius + 2;
    const low = (axis: 0 | 1 | 2) => Math.min(from[axis], to[axis]) - margin;
    const high = (axis: 0 | 1 | 2) => Math.max(from[axis], to[axis]) + margin;
    const box = [low(0), high(0), low(1), high(1), low(2), high(2)] as const;
    branches.push({ a: from, b: to, radius, box });
    if (depth === 0) return;
    for (let i = 0; i < 2; i++) {
      const jitter = () => (rand() - 0.5) * 0.9;
      const d = [direction[0] + jitter(), direction[1] + jitter(), direction[2] + jitter()];
      const n = Math.hypot(d[0] ?? 0, d[1] ?? 0, d[2] ?? 0);
      grow(
        to,
        [(d[0] ?? 0) / n, (d[1] ?? 0) / n, (d[2] ?? 0) / n],
        length * 0.78,
        radius * 0.76,
        depth - 1,
      );
    }
  };
  for (const side of [-1, 1]) {
    const hilum: Point = [side * 45, 5, 40];
    for (const [dx, dy, dz] of [
      [0.6, -0.3, 0.7],
      [0.8, 0.1, 0.1],
      [0.5, 0.4, -0.7],
      [0.6, -0.5, -0.5],
      [0.4, 0.6, 0.4],
    ] as const) {
      const n = Math.hypot(dx, dy, dz);
      grow(hilum, [(side * dx) / n, dy / n, dz / n], 30, 6, 5);
    }
  }
  return branches;
}

/** Small bowel and colon: random walks through the lower abdomen. */
function bowelLoops(): {
  points: Point[];
  radius: number;
  z: number;
  gas: boolean;
  gasLevel: number;
}[] {
  const rand = random(11);
  return Array.from({ length: 18 }, (_, n) => {
    const radius = n < 4 ? 20 : 11 + 4 * rand();
    let at: Point = [(rand() - 0.5) * 200, -60 + 70 * rand(), -125 - 75 * rand()];
    const points: Point[] = [at];
    let heading = rand() * Math.PI * 2;
    for (let i = 0; i < 7; i++) {
      heading += (rand() - 0.5) * 2.2;
      const next: Point = [
        Math.max(-115, Math.min(115, at[0] + Math.cos(heading) * 34)),
        Math.max(-85, Math.min(30, at[1] + Math.sin(heading) * 22)),
        Math.max(-215, Math.min(-115, at[2] + (rand() - 0.5) * 30)),
      ];
      points.push(next);
      at = next;
    }
    const z = points.reduce((sum, point) => sum + point[2], 0) / points.length;
    const gasLevel = Math.min(...points.map((point) => point[1])) + radius * 0.6;
    return { points, radius, z, gas: rand() < 0.45, gasLevel };
  });
}

/** Ribs: posterior end height (mm) of each of the twelve pairs. */
const RIB_LEVELS = Array.from({ length: 12 }, (_, i) => 150 - i * 21);

/** Cortex of a bone at signed distance `d`: dense shell, lighter marrow. */
const bone = (d: number) => (d > -2 ? 950 : 260);

/** Height (mm) of the diaphragm's dome under the right (x < 0) and left lungs. */
function dome(x: number, y: number): number {
  const right = x < 0;
  const cx = right ? -70 : 70;
  const top = right ? -22 : -36;
  return top - 0.006 * ((x - cx) ** 2 + (y - 10) ** 2);
}

/** Signed distance (mm) to the liver. */
function liverDistance(p: Point): number {
  const [x, y, z] = p;
  return Math.max(
    ellipsoid(p, [-50, 0, -60], [100, 88, 80]),
    z - dome(x, y) + 3,
    x - 55 + 0.3 * (z + 60),
  );
}

/** Signed distance (mm) to the liver lesion. */
function lesionDistance(p: Point): number {
  const [x, y, z] = p;
  return ellipsoid(p, [-82, -20, -82], [17, 15, 16]) + 2.5 * fbm(x / 6, y / 6, z / 6, 11);
}

/** What a liver segmentation of the CT finds at a point: 1 liver, 2 the lesion, 0 neither. */
export function chestSegment(x: number, y: number, z: number): 0 | 1 | 2 {
  const p: Point = [x, y, z];
  if (liverDistance(p) > 0) return 0;
  return lesionDistance(p) < 0 ? 2 : 1;
}

interface ChestModel {
  readonly hu: (x: number, y: number, z: number) => number;
}

function chestModel(): ChestModel {
  const vessels = lungVessels();
  const bowel = bowelLoops();
  const aorta: Point[] = [
    [8, -18, 30],
    [6, -16, 95],
    [8, -2, 122],
    [18, 30, 118],
    [24, 42, 95],
    [20, 48, 0],
    [10, 48, -90],
    [6, 46, -210],
  ];
  const ivc: Point[] = [
    [-26, 34, -210],
    [-28, 28, -80],
    [-30, 10, -30],
    [-24, -10, 5],
  ];
  const svc: Point[] = [
    [-30, -8, 160],
    [-28, -12, 70],
  ];
  const pulmonaryTrunk: Point[] = [
    [6, -30, 50],
    [14, -20, 90],
    [30, 0, 92],
  ];
  const oesophagus: Point[] = [
    [6, 26, 210],
    [6, 28, 40],
  ];
  const trachea: Point[] = [
    [0, 8, 210],
    [0, 10, 100],
  ];
  const bronchi: Point[][] = [
    [
      [0, 10, 100],
      [-34, 14, 80],
      [-52, 18, 60],
    ],
    [
      [0, 10, 100],
      [36, 16, 78],
      [56, 20, 56],
    ],
  ];
  const portal: Point[][] = [
    [
      [-20, 20, -95],
      [-55, 5, -75],
      [-90, -10, -60],
    ],
    [
      [-55, 5, -75],
      [-60, -35, -55],
    ],
    [
      [-55, 5, -75],
      [-80, 30, -105],
    ],
  ];

  return {
    hu(x, y, z) {
      const p: Point = [x, y, z];
      // The body's outline: a torso narrowing into the neck above the shoulders.
      const neck = smooth(150, 185, z);
      const a = 165 - (165 - 62) * neck + 4 * smooth(-60, -200, z);
      const b = 118 - (118 - 58) * neck;
      const cy = 6 + 4 * neck;
      const skin = ellipse(x, y, 0, cy, a, b);
      // The table under the patient.
      let v = -1000;
      const table = Math.abs(y - (130 + 0.0006 * x * x)) - 4;
      if (Math.abs(x) < 190) v += (100 + 1000) * inside(table);
      if (skin > 2) return v + 3 * fbm(x / 9, y / 9, z / 9, 1);
      const mix = (d: number, value: number) => {
        const c = inside(d);
        if (c > 0) v = v + (value - v) * c;
      };
      mix(skin, -105 + 10 * fbm(x / 6, y / 6, z / 6, 2));
      // Muscle under the fat, then the body cavity, filled with fat.
      const muscleA = a - 14 - 4 * fbm(z / 40, 0, 0, 3);
      const muscle = ellipse(x, y, 0, cy, muscleA, b - 13);
      mix(muscle, 48);
      const cavity = ellipse(x, y, 0, cy - 2, a - 27, b - 27);
      mix(cavity, -92 + 8 * fbm(x / 5, y / 5, z / 5, 4));
      if (neck < 0.9) {
        // Paraspinal muscles.
        for (const side of [-1, 1]) mix(ellipse(x, y, side * 34, 92, 28, 22), 52);
      }

      // Thorax.
      for (const side of [-1, 1]) {
        const cx = side * 68;
        const top = 178;
        const t = (z - dome(x, y)) / (top - dome(x, y));
        if (t > 0 && t < 1) {
          const taper = Math.sqrt(Math.max(0, 1 - ((2 * t - 1) * 0.98) ** 6)) * (1 - 0.55 * t * t);
          const lung = ellipse(x, y, cx + side * 6 * t, 14, 60 * taper + 2, 84 * taper + 2);
          const below = (dome(x, y) - z) * 1.5;
          const heartGap = ellipsoid(p, [20, -24, 28], [70, 56, 62]);
          const d = Math.max(lung, below, -heartGap - 2);
          if (d < 2) {
            let lungHu = -870 + 22 * fbm(x / 4, y / 4, z / 4, 5);
            // Dependent lung is a little denser.
            lungHu += 0.45 * Math.max(0, y);
            // Small vessels seen end-on, fewer toward the pleura.
            const blob = noise3(x / 4.5, y / 4.5, z / 10, 8);
            lungHu += 920 * smooth(0.6, 0.72, blob) * smooth(-4, -30, d);
            mix(d, lungHu);
            for (const { a: va, b: vb, radius, box } of vessels) {
              const [x0, x1, y0, y1, z0, z1] = box;
              if (x < x0 || x > x1 || y < y0 || y > y1 || z < z0 || z > z1) continue;
              const vd = tube(p, [va, vb], radius);
              if (vd < 1.5) mix(Math.max(vd, d), 70);
            }
          }
        }
      }
      // Heart: myocardium and contrast-filled chambers.
      const heart = ellipsoid(p, [18, -26, 26], [62, 50, 56]);
      if (heart < 2) {
        mix(heart, 55);
        mix(ellipsoid(p, [40, -26, 18], [30, 25, 32]), 240);
        mix(ellipsoid(p, [-6, -44, 30], [34, 20, 34]), 190);
        mix(ellipsoid(p, [-20, -8, 46], [26, 22, 26]), 200);
        mix(ellipsoid(p, [20, 6, 50], [32, 18, 22]), 230);
      }
      mix(tube(p, aorta, 13), 250);
      mix(tube(p, svc, 10), 170);
      mix(tube(p, pulmonaryTrunk, 13), 210);
      mix(tube(p, trachea, 9), -990);
      for (const bronchus of bronchi) mix(tube(p, bronchus, 6), -990);
      mix(tube(p, oesophagus, 6), -40);

      // Upper abdomen, under the diaphragm.
      if (z < dome(x, y) + 4) {
        const liver = liverDistance(p);
        if (liver < 2) {
          mix(liver, 108 + 6 * fbm(x / 7, y / 7, z / 7, 6));
          for (const branch of portal) mix(tube(p, branch, 6.5), 170);
          // A hypodense lesion with a faint rim.
          const lesion = lesionDistance(p);
          mix(lesion - 2, 70);
          mix(lesion, 38 + 4 * fbm(x / 3, y / 3, z / 3, 12));
        }
        mix(Math.max(ellipsoid(p, [92, 50, -58], [28, 52, 46]), z - dome(x, y) + 3), 118);
        const stomach = ellipsoid(p, [56, -30, -50], [44, 36, 40]);
        if (stomach < 2) {
          mix(stomach, 45);
          mix(stomach + 4, y < -36 + 3 * fbm(x / 8, z / 8, 0, 9) ? -980 : 18);
        }
        mix(ellipsoid(p, [22, 18, -110], [60, 14, 14]), 95);
      }
      // Kidneys: cortex, medulla and the renal pelvis.
      for (const [side, kz] of [
        [-1, -150],
        [1, -138],
      ] as const) {
        const kidney = ellipsoid(p, [side * 74, 62, kz], [26, 24, 52]);
        if (kidney < 2) {
          mix(kidney, 190);
          mix(kidney + 7 + 3 * Math.sin(Math.atan2(z - kz, y - 62) * 7), 125);
          mix(ellipsoid(p, [side * 62, 58, kz], [8, 10, 20]), 15);
        }
      }
      // Bowel below the stomach: winding loops of fluid with some gas, in mesenteric fat.
      if (z < -105) {
        for (const loop of bowel) {
          if (Math.abs(z - loop.z) > 40) continue;
          const d = tube(p, loop.points, loop.radius);
          if (d < 2) {
            mix(d, 42);
            const gas = loop.gas && y < loop.gasLevel;
            mix(d + 2.5, gas ? -960 : 18 + 6 * fbm(x / 4, y / 4, z / 4, 14));
          }
        }
        for (const side of [-1, 1]) {
          mix(ellipse(x, y, side * 42, 74, 16 + 0.15 * (-120 - z), 18), 50);
        }
      }
      mix(tube(p, ivc, 12), 150);

      // Spine: vertebral bodies with discs, canal and posterior elements.
      if (neck < 0.98 || Math.abs(x) < 40) {
        const level = ((z + 400) % 31) / 31;
        const body = ellipse(x, y, 0, 58, 24, 19);
        if (level > 0.18) mix(body, bone(body));
        else mix(body, 90);
        const canal = Math.hypot(x, y - 88);
        if (level > 0.3 && level < 0.85 && y > 80) {
          const lamina = Math.abs(canal - 11.5) - 3;
          mix(lamina, bone(lamina));
          const tilt = y - 100 - 0.4 * (level - 0.5) * 31;
          const spinous = Math.max(Math.abs(x) - 3.5, Math.abs(tilt - 10) - 12);
          mix(spinous, bone(spinous));
          const transverse = Math.max(Math.abs(y - 84) - 4, Math.abs(Math.abs(x) - 26) - 10);
          if (z > -170) mix(transverse, bone(transverse));
        }
        mix(canal - 8.5, 15);
      }
      // Ribs, the sternum and the clavicles.
      if (z > -140 && neck < 0.7) {
        const angle = Math.atan2(x, y - 30);
        if (Math.abs(angle) < 2.75) {
          const ring = ellipse(x, y, 0, cy - 2, a - 21, b - 20);
          const lateral = Math.abs(angle) / Math.PI;
          for (const [i, level] of RIB_LEVELS.entries()) {
            // Each rib falls about three vertebrae from the spine to the front.
            const height = level - 95 * lateral ** 1.5;
            if (Math.abs(z - height) > 9) continue;
            if (lateral > (i > 9 ? 0.5 : 0.86 - 0.012 * i)) continue;
            const d = Math.hypot(ring * 1.4, (z - height) * 0.9) - 5;
            mix(d, 650);
          }
        }
        const sternum = Math.max(
          ellipse(x, y, 0, -104, 13 + 0.05 * (z - 20), 6),
          Math.abs(z - 75) - 65,
        );
        mix(sternum, 420);
      }
      for (const side of [-1, 1]) {
        const clavicle = tube(
          p,
          [
            [side * 18, -92, 168],
            [side * 70, -88, 172],
            [side * 140, -50, 182],
          ],
          7,
        );
        mix(clavicle, bone(clavicle));
        const scapula = Math.max(
          Math.abs((y - 96) * 0.9 + (Math.abs(x) - 120) * 0.35) - 3.5,
          Math.abs(Math.abs(x) - 118) - 32,
          Math.abs(z - 120) - 55,
        );
        if (side === Math.sign(x)) mix(scapula, bone(scapula + 1));
      }
      return v;
    },
  };
}

/** The CT's voxels in Hounsfield units, slice after slice (inferior first), row after row. */
export function chestCtVolume(): Int16Array {
  const { size, slices, spacing, thickness } = CHEST_CT;
  const model = chestModel();
  const rand = random(3);
  const voxels = new Int16Array(size * size * slices);
  for (let k = 0; k < slices; k++) {
    const z = (k - slices / 2) * thickness;
    for (let j = 0; j < size; j++) {
      const y = (j - (size - 1) / 2) * spacing;
      for (let i = 0; i < size; i++) {
        const x = (i - (size - 1) / 2) * spacing;
        const value = model.hu(x, y, z) + 9 * gaussian(rand);
        voxels[(k * size + j) * size + i] = Math.round(Math.max(-1024, Math.min(3000, value)));
      }
    }
  }
  return voxels;
}

/** The CT as DICOM: axial slices, soft-tissue window. */
export function chestCt(
  pseudonym: string,
  options: { patientId?: string; studyUid?: string; studyDate?: string } = {},
): CtSeries {
  const { size, slices, spacing, thickness } = CHEST_CT;
  const voxels = chestCtVolume();
  return ctSeries(pseudonym, {
    ...options,
    size,
    slices,
    spacing,
    thickness,
    description: "CT chest abdomen with contrast",
    value: (x, y, slice) => voxels[(slice * size + y) * size + x] ?? -1024,
  });
}

// --- Brain MRI ---------------------------------------------------------------------------------

/** The MR's grid: 192 × 192 pixels of 1.2 mm and 36 slices 4 mm apart, centred on the origin. */
export const BRAIN_MR = { size: 192, slices: 36, spacing: 1.2, thickness: 4 } as const;

export type MrSequence = "t1" | "t1c" | "t2" | "flair";

type Tissue =
  | "air"
  | "scalp"
  | "skull"
  | "csf"
  | "gm"
  | "wm"
  | "deep"
  | "edema"
  | "core"
  | "rim"
  | "eye"
  | "muscle";

/** Signal of each tissue (0–1) per sequence, roughly as these contrasts show them. */
const SIGNAL: Record<MrSequence, Record<Tissue, number>> = {
  t1: {
    air: 0,
    scalp: 0.92,
    skull: 0.06,
    csf: 0.1,
    gm: 0.5,
    wm: 0.74,
    deep: 0.58,
    edema: 0.42,
    core: 0.22,
    rim: 0.48,
    eye: 0.12,
    muscle: 0.4,
  },
  t1c: {
    air: 0,
    scalp: 0.92,
    skull: 0.06,
    csf: 0.1,
    gm: 0.52,
    wm: 0.74,
    deep: 0.6,
    edema: 0.42,
    core: 0.24,
    rim: 1,
    eye: 0.12,
    muscle: 0.45,
  },
  t2: {
    air: 0,
    scalp: 0.62,
    skull: 0.05,
    csf: 1,
    gm: 0.56,
    wm: 0.36,
    deep: 0.46,
    edema: 0.8,
    core: 0.9,
    rim: 0.55,
    eye: 1,
    muscle: 0.3,
  },
  flair: {
    air: 0,
    scalp: 0.6,
    skull: 0.05,
    csf: 0.06,
    gm: 0.58,
    wm: 0.42,
    deep: 0.52,
    edema: 0.96,
    core: 0.5,
    rim: 0.72,
    eye: 0.08,
    muscle: 0.32,
  },
};

/** The tissue at a point of the head. */
function brainTissue(x: number, y: number, z: number): Tissue {
  const p: Point = [x, y, z];
  const head = ellipsoid(p, [0, 4, -8], [74, 96, 94]);
  if (head > 0) return "air";
  // The face and orbits sit low and in front.
  if (z < -28 && y < -60) {
    for (const side of [-1, 1]) {
      if (ellipsoid(p, [side * 32, -72, -40], [12, 12, 12]) < 0) return "eye";
    }
  }
  if (head > -5) return "scalp";
  if (head > -11) return "skull";
  const brain = ellipsoid(p, [0, 6, -4], [62, 82, 80]) + 3 * fbm(x / 30, y / 30, z / 30, 21);
  if (z < -40 && y < -40) return head > -16 ? "muscle" : "csf";
  if (brain > 0) return "csf";
  const depth = -brain;
  // Tumour: necrotic core, enhancing rim and the oedema around it.
  const tumour = ellipsoid(p, [-34, -22, 6], [12, 13, 12]) + 2 * fbm(x / 5, y / 5, z / 5, 22);
  if (tumour < -3.5) return "core";
  if (tumour < 0) return "rim";
  const edema = ellipsoid(p, [-32, -20, 4], [26, 34, 26]) + 9 * fbm(x / 9, y / 9, z / 9, 23);
  // Interhemispheric fissure.
  if (Math.abs(x + 1.5 * Math.sin(y / 30)) < 1.6 && (z > 6 || y < -30 || y > 50) && depth < 46) {
    return "csf";
  }
  // Ventricles: the lateral ventricles' bodies and horns, the third ventricle.
  for (const side of [-1, 1]) {
    const body = ellipsoid(p, [side * (7 + 0.05 * (y + 30)), 2 + 0.25 * z, 8], [4.5, 30, 13]);
    const temporal = ellipsoid(p, [side * 28, 10, -16], [3.5, 14, 4]);
    if (Math.min(body, temporal) < 0) return "csf";
  }
  if (Math.abs(x) < 1.8 && Math.abs(y - 8) < 12 && z > -10 && z < 6) return "csf";
  // Deep grey matter: thalami and the lentiform nuclei.
  for (const side of [-1, 1]) {
    if (ellipsoid(p, [side * 9, 16, 0], [7, 11, 8]) < 0) return "deep";
    if (ellipsoid(p, [side * 21, -6, 2], [5, 12, 8]) < 0) return edema < 0 ? "edema" : "deep";
  }
  // Cerebellum: fine folia low at the back.
  if (z < -26 && y > 20) {
    const folia = Math.sin(z * 0.9 + 3 * fbm(x / 12, y / 12, z / 12, 24));
    if (depth < 30) return folia > 0.6 ? "csf" : folia > -0.1 ? "gm" : "wm";
  }
  // Cortex: radial sulci where a pattern on the brain's surface crosses zero, lined with grey
  // matter (left and right alike, as in a real brain).
  if (depth < 21) {
    const sulcus = sulcusDistance(Math.abs(x), y, z);
    if (sulcus < 0.9 && depth < 17) return "csf";
    if (depth < 2.6 || (sulcus < 3.4 && depth < 19.5)) {
      return edema < 0 && depth > 2 ? "edema" : "gm";
    }
  }
  return edema < 0 ? "edema" : "wm";
}

/** Distance (mm, roughly) from the nearest sulcus, along the brain's surface. */
function sulcusDistance(x: number, y: number, z: number): number {
  // Mostly radial, so sulci run inward, with some of the point's depth, so they wind.
  const pattern = (px: number, py: number, pz: number) => {
    const r = Math.hypot(px, py - 6, pz + 4) || 1;
    const k = (0.65 * (58 / r) + 0.35) / 11;
    return fbm(px * k, (py - 6) * k + 0.5, (pz + 4) * k, 25);
  };
  const n = pattern(x, y, z);
  const h = 0.8;
  const gradient = Math.hypot(
    pattern(x + h, y, z) - n,
    pattern(x, y + h, z) - n,
    pattern(x, y, z + h) - n,
  );
  return Math.abs(n) / (gradient / h + 1e-4);
}

/** The head's tissues on the MR grid at twice its in-plane resolution, computed once. */
let tissues: { grid: Uint8Array; names: Tissue[] } | undefined;

function tissueGrid(): { grid: Uint8Array; names: Tissue[] } {
  if (tissues) return tissues;
  const { size, slices, spacing, thickness } = BRAIN_MR;
  const names: Tissue[] = [];
  const index = new Map<Tissue, number>();
  const n = size * 2;
  const grid = new Uint8Array(n * n * slices);
  for (let k = 0; k < slices; k++) {
    const z = (k - slices / 2) * thickness;
    for (let j = 0; j < n; j++) {
      const y = ((j - (n - 1) / 2) * spacing) / 2;
      for (let i = 0; i < n; i++) {
        const x = ((i - (n - 1) / 2) * spacing) / 2;
        const tissue = brainTissue(x, y, z);
        let id = index.get(tissue);
        if (id === undefined) {
          id = names.length;
          names.push(tissue);
          index.set(tissue, id);
        }
        grid[(k * n + j) * n + i] = id;
      }
    }
  }
  tissues = { grid, names };
  return tissues;
}

/** One MR sequence of the brain study: axial slices, with a coil's shading and noise. */
export function brainMr(
  pseudonym: string,
  sequence: MrSequence,
  options: { patientId?: string; studyUid?: string; studyDate?: string; description?: string } = {},
): CtSeries {
  const { size, slices, spacing, thickness } = BRAIN_MR;
  const rand = random(31 + sequence.length);
  const signal = SIGNAL[sequence];
  return ctSeries(pseudonym, {
    ...options,
    modality: "MR",
    size,
    slices,
    spacing,
    thickness,
    window: [-524, 1000],
    value: (i, j, k) => {
      const x = (i - (size - 1) / 2) * spacing;
      const y = (j - (size - 1) / 2) * spacing;
      const z = (k - slices / 2) * thickness;
      // Average the four sub-samples, so tissue borders blend as partial volumes do.
      const { grid, names } = tissueGrid();
      const n = size * 2;
      let total = 0;
      for (const [dx, dy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const) {
        const id = grid[(k * n + 2 * j + dy) * n + 2 * i + dx] ?? 0;
        total += signal[names[id] ?? "air"];
      }
      const shading = 1 + 0.08 * Math.sin(x / 70 + 0.5) - 0.06 * (y / 120);
      const s = (total / 4) * shading * (1 + 0.04 * fbm(x / 6, y / 6, z / 6, 26));
      // Rician noise: the magnitude of the signal plus complex Gaussian noise.
      const re = s + 0.022 * gaussian(rand);
      const im = 0.022 * gaussian(rand);
      return Math.round(Math.hypot(re, im) * 900) - 1024;
    },
  });
}

// --- Clinical photo ----------------------------------------------------------------------------

/** The photo's size and the lesion's centre in it. */
export const LESION_PHOTO = { width: 1200, height: 900, cx: 624, cy: 432 } as const;

/** The lesion's radius (pixels, before its horizontal squeeze) in direction `angle`. */
function photoBorder(angle: number): number {
  return (
    190 +
    34 * Math.sin(angle * 3 + 0.8) +
    18 * Math.sin(angle * 7 + 2) +
    40 * fbm(Math.cos(angle) * 2, Math.sin(angle) * 2, 3, 45)
  );
}

/** The lesion's outline in the photo's pixels: `points` vertices, closed. */
export function lesionOutline(points = 48): [number, number][] {
  const { cx, cy } = LESION_PHOTO;
  const ring = Array.from({ length: points }, (_, i): [number, number] => {
    const angle = -Math.PI + (2 * Math.PI * i) / points;
    const r = photoBorder(angle) - 2;
    return [
      Math.round((cx + (r * Math.cos(angle)) / 1.12) * 10) / 10,
      Math.round((cy + r * Math.sin(angle)) * 10) / 10,
    ];
  });
  return [...ring, ring[0] as [number, number]];
}

/**
 * A clinical photo (RGB PNG, 1200 × 900) of skin with an irregular, variegated pigmented lesion
 * and a few hairs, under soft light.
 */
export function lesionPhoto(): Uint8Array {
  const { width, height, cx, cy } = LESION_PHOTO;
  const rand = random(41);
  const hairs = Array.from({ length: 9 }, () => ({
    x: rand() * width,
    y: rand() * height,
    angle: rand() * Math.PI,
    length: 140 + rand() * 220,
    bend: (rand() - 0.5) * 0.004,
  }));
  return synthPng({ width, height, colourType: 2, bitDepth: 8 }, (px, py) => {
    const x = px - cx;
    const y = py - cy;
    const angle = Math.atan2(y, x);
    // Skin: warm base tone, pores and fine lines, light falling off to the corners.
    const light = 1 - 0.28 * ((px / width - 0.45) ** 2 + (py / height - 0.4) ** 2);
    const pores = noise3(px / 3.2, py / 3.2, 0, 42);
    const lines = Math.sin((px * 0.6 + py) / 7 + 3 * noise3(px / 60, py / 60, 1, 43));
    const blotch = fbm(px / 140, py / 140, 2, 44);
    let rgb = [
      214 + 14 * blotch - 6 * Math.max(0, pores - 0.4) * 4 - 1.2 * lines,
      168 + 10 * blotch - 6 * Math.max(0, pores - 0.4) * 4 - 1.2 * lines,
      140 + 8 * blotch - 5 * Math.max(0, pores - 0.4) * 4 - 1 * lines,
    ];
    // The lesion: an irregular border and patches of light and dark brown.
    const border = photoBorder(angle);
    const r = Math.hypot(x * 1.12, y);
    const edge = smooth(border + 5, border - 7, r);
    if (edge > 0) {
      const tone = fbm(x / 70, y / 70, 4, 46);
      const dots = smooth(0.3, 0.5, fbm(x / 8, y / 8, 5, 47)) * smooth(border - 20, border - 50, r);
      const core = smooth(border * 0.8, border * 0.2, r);
      const brown = [
        120 - 40 * tone - 30 * core - 35 * dots,
        78 - 28 * tone - 22 * core - 28 * dots,
        58 - 20 * tone - 14 * core - 18 * dots,
      ];
      const pinkish = smooth(0.25, 0.6, fbm(x / 50, y / 50, 6, 48)) * core * 0.35;
      rgb = rgb.map((value, c) => {
        const lesion = (brown[c] ?? 0) * (1 - pinkish) + ([176, 112, 118][c] ?? 0) * pinkish;
        return value + (lesion - value) * edge;
      });
    }
    // Hairs: thin dark curves across the field.
    for (const hair of hairs) {
      const dx = px - hair.x;
      const dy = py - hair.y;
      const along = dx * Math.cos(hair.angle) + dy * Math.sin(hair.angle);
      if (Math.abs(along) > hair.length / 2) continue;
      const across =
        -dx * Math.sin(hair.angle) + dy * Math.cos(hair.angle) - hair.bend * along * along;
      const h = smooth(1.6, 0.4, Math.abs(across));
      if (h > 0) rgb = rgb.map((value) => value + (52 - value) * h * 0.85);
    }
    const grain = (rand() - 0.5) * 6;
    return rgb.map((value) => Math.max(0, Math.min(255, Math.round(value * light + grain))));
  });
}
