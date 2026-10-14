/**
 * The volume plugin's sample for the wizard's workspace preview (spec §11, WP-73; declared by the
 * plugin since WP-106): a synthetic head as a NIfTI-1 volume per MR-like sequence, made in the
 * page. Nothing here comes from a patient.
 */
import type { PreviewSequence, PreviewSeries } from "@yggdrasil/plugin-api";

type Tissue = "fat" | "bone" | "brain" | "csf" | "lesion" | "rim";

/** Signal of each tissue (0–1) by contrast, roughly as these sequences show them. */
const CONTRASTS = {
  t1: { fat: 0.95, bone: 0.05, brain: 0.6, csf: 0.15, lesion: 0.35, rim: 0.4 },
  t1c: { fat: 0.95, bone: 0.05, brain: 0.6, csf: 0.15, lesion: 0.35, rim: 1 },
  t2: { fat: 0.7, bone: 0.05, brain: 0.45, csf: 1, lesion: 0.85, rim: 0.75 },
  flair: { fat: 0.6, bone: 0.05, brain: 0.5, csf: 0.08, lesion: 1, rim: 0.9 },
} as const satisfies Record<string, Record<Tissue, number>>;
export type Contrast = keyof typeof CONTRASTS;
const CONTRAST_ORDER: readonly Contrast[] = ["t1", "t2", "flair", "t1c"];

/** The contrast a sequence shows: its ID or name ("T1c", "t1-ce" …), else one in turn. */
export function contrastOf(sequence: { id: string; name?: string } | undefined, at = 0): Contrast {
  for (const text of [sequence?.id, sequence?.name]) {
    const key = text?.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (key === "t1" || key === "t2" || key === "flair") return key;
    if (key === "t1c" || key === "t1ce" || key === "t1gd" || key === "t1post") return "t1c";
  }
  return CONTRAST_ORDER[at % CONTRAST_ORDER.length] ?? "t1";
}

function tissueAt(x: number, y: number, z: number): Tissue | null {
  const r = Math.hypot(x / 0.9, y, z / 1.1);
  if (r > 1) return null;
  if (r > 0.92) return "fat";
  if (r > 0.84) return "bone";
  if (Math.hypot(x / 0.12, (y + 0.05) / 0.3, z / 0.45) < 1) return "csf";
  const lesion = Math.hypot(x - 0.38, y + 0.25, z - 0.1);
  if (lesion < 0.14) return "lesion";
  if (lesion < 0.2) return "rim";
  return "brain";
}

/** Voxels of the sample volume: 48 × 48 × 32, 4 mm each. */
export const SAMPLE_VOLUME = { nx: 48, ny: 48, nz: 32, spacing: 4 } as const;

/** A synthetic head in `contrast` as NIfTI-1 (int16, a scanner sform centred on the origin). */
export function sampleVolume(contrast: Contrast): Uint8Array<ArrayBuffer> {
  const { nx, ny, nz, spacing } = SAMPLE_VOLUME;
  const offset = 352;
  const out = new Uint8Array(offset + nx * ny * nz * 2);
  const view = new DataView(out.buffer);
  view.setInt32(0, 348, true);
  for (const [i, v] of [3, nx, ny, nz, 1, 1, 1, 1].entries()) view.setInt16(40 + 2 * i, v, true);
  view.setInt16(70, 4, true); // DT_SIGNED_SHORT
  view.setInt16(72, 16, true);
  for (const [i, v] of [1, spacing, spacing, spacing, 1, 1, 1, 1].entries()) {
    view.setFloat32(76 + 4 * i, v, true);
  }
  view.setFloat32(108, offset, true);
  view.setFloat32(112, 1, true);
  out[123] = 2; // NIFTI_UNITS_MM
  view.setInt16(254, 1, true); // sform_code: scanner
  const sizes = [nx, ny, nz];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) view.setFloat32(280 + 16 * r + 4 * c, r === c ? spacing : 0, true);
    view.setFloat32(280 + 16 * r + 12, (-((sizes[r] ?? 1) - 1) * spacing) / 2, true);
  }
  out.set(new TextEncoder().encode("n+1\0"), 344);
  const signal = CONTRASTS[contrast];
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        // RAS voxels: i towards the left of the screen's patient, j anterior, k superior.
        const tissue = tissueAt(
          (i - (nx - 1) / 2) / (nx / 2),
          -(j - (ny - 1) / 2) / (ny / 2),
          (k - (nz - 1) / 2) / (nz / 2),
        );
        const value = tissue === null ? 0 : Math.round(1000 * signal[tissue]);
        view.setInt16(offset + 2 * (i + nx * (j + ny * k)), value, true);
      }
    }
  }
  return out;
}

/** One series per sequence (one without sequences), each a head in the sequence's contrast. */
export function volumeSamples(sequences: readonly PreviewSequence[]): PreviewSeries[] {
  const list = sequences.length > 0 ? sequences : [undefined];
  return list.map((sequence, at) => {
    const contrast = contrastOf(sequence, at);
    return {
      key: `${sequence?.id ?? ""}-${contrast}`,
      ...(sequence && { sequence: sequence.id }),
      assets: [
        {
          key: `volume-${contrast}`,
          meta: { kind: "asset", format: "nifti", mediaType: "application/x-nifti" },
          bytes: () => sampleVolume(contrast),
        },
      ],
    };
  });
}
