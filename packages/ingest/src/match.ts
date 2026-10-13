/**
 * First guesses for the assignment of a series (spec §11): its manifest modality entry and its
 * sequence. The uploader confirms or changes them before uploading.
 */
import type { DeidSettings, ManifestModality, Sequence } from "@yggdrasil/specs";

/** Lower-case letters and digits only: `T1-C+` → `t1c`. */
const compact = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** Names a person typed; encrypted names the page could not open are skipped. */
const plain = (name: unknown) => (typeof name === "string" ? name : "");

/**
 * The sequence whose ID or name starts one of the words of `label`, the longest such match
 * winning: "AX T1C POST" is T1c rather than T1, "T2 FLAIR" is FLAIR rather than T2.
 */
export function matchSequence(
  label: string,
  sequences: readonly Sequence[] | undefined,
): string | undefined {
  let best: { id: string; score: number } | undefined;
  for (const word of words(label)) {
    for (const sequence of sequences ?? []) {
      for (const key of [compact(sequence.id), compact(plain(sequence.name))]) {
        if (key && word.startsWith(key) && key.length > (best?.score ?? 0)) {
          best = { id: sequence.id, score: key.length };
        }
      }
    }
  }
  return best?.id;
}

/** Words that name each DICOM modality in an entry's ID or name. */
const MODALITY_WORDS: Readonly<Record<string, readonly string[]>> = {
  CT: ["ct", "cbct", "tomography"],
  MR: ["mr", "mri", "magnetic"],
  PT: ["pt", "pet", "petct"],
  CR: ["cr", "xray", "radiograph", "radiography"],
  DX: ["dx", "xray", "radiograph", "radiography"],
  MG: ["mg", "mammo", "mammography"],
  IO: ["io", "intraoral", "dental"],
  PX: ["px", "panoramic", "pano", "opg"],
  US: ["us", "ultrasound", "echo", "echography", "sonography", "pocus"],
};

/**
 * The entry a series of this DICOM Modality most likely belongs to: the first candidate whose
 * ID or name names the modality, else the first candidate.
 */
export function matchEntry(
  candidates: readonly ManifestModality[],
  dicomModality?: string,
): ManifestModality | undefined {
  const wanted = MODALITY_WORDS[dicomModality ?? ""] ?? [];
  return (
    candidates.find((entry) =>
      [...words(entry.id), ...words(plain(entry.name)), compact(entry.id)].some((word) =>
        wanted.includes(word),
      ),
    ) ?? candidates[0]
  );
}

/** The DICOM profile; the descriptors list it first, so it is also the default. */
export const DICOM_PROFILE = "ps3.15-basic";

/** An entry's de-identification settings; without any, the default profile and no options. */
export function deidOf(entry: ManifestModality): Required<DeidSettings> {
  return { profile: entry.deid?.profile ?? DICOM_PROFILE, options: entry.deid?.options ?? [] };
}

/**
 * The entries a series of `format` may belong to: those accepting the format, and for DICOM
 * those de-identifying with the DICOM profile (`strip-metadata` is for images only).
 */
export function candidateEntries(
  entries: readonly ManifestModality[],
  format: string,
): ManifestModality[] {
  return entries.filter(
    (entry) =>
      (!entry.formats || entry.formats.includes(format)) &&
      (format !== "dicom" || deidOf(entry).profile === DICOM_PROFILE),
  );
}
