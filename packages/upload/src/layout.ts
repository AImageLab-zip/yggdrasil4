/**
 * What an upload learns of a series from its de-identified assets (specs/geometry/volume-v1.md):
 * the canonical geometry and volumes its metadata records, and each asset's identity, by which a
 * resumed upload recognises what it already stored. Shared by the web app's upload
 * orchestrator and the `ygg` command line.
 */
import { dicomVolume, splitVolumes } from "@yggdrasil/cornerstone/geometry";
import { readVolumeLayout } from "@yggdrasil/cornerstone/volume-file";
import type { AssetMeta, SeriesMeta, VolumeGeometry } from "@yggdrasil/specs";

/** What a series' geometry needs to know of one of its sealed assets. */
export interface SealedMeta {
  readonly id: string;
  readonly meta: AssetMeta;
  readonly volume?: VolumeGeometry;
  /** How many volumes the file holds: a 4D NIfTI file's (volume-v1.md §7). */
  readonly volumes?: number;
}

/**
 * The canonical geometry of a de-identified NIfTI or NRRD file, from its header alone
 * (specs/geometry/volume-v1.md §4, §5), and how many volumes it holds (a 4D NIfTI file's, §7);
 * none for other formats, and for files that are not v1 volumes (sheared, a datatype or space the
 * viewer does not read).
 */
export async function fileGeometry(
  bytes: ArrayBuffer,
  meta: AssetMeta,
): Promise<Pick<SealedMeta, "volume" | "volumes">> {
  if (meta.format !== "nifti" && meta.format !== "nrrd") return {};
  try {
    const { geometry, volumes } = await readVolumeLayout(new Uint8Array(bytes), meta.format);
    return { volume: geometry, ...(volumes > 1 ? { volumes } : {}) };
  } catch {
    return {};
  }
}

type SeriesVolumes = NonNullable<SeriesMeta["volumes"]>;

/** At most this many volumes are listed in a series' metadata (`volumes` in entity-meta-v1). */
const MAX_VOLUMES = 4096;

/**
 * A series' canonical geometry and its volumes (volume-v1.md §3, §7): a DICOM volume's, or volume
 * 0's of a series that holds several, once every instance's metadata is known; or the header's
 * of a series' one NIfTI or NRRD file, with a 4D file's volumes.
 */
export function seriesLayout(
  metas: readonly SealedMeta[],
): Pick<SeriesMeta, "geometry" | "volumes"> {
  const [only] = metas;
  if (metas.length > 0 && metas.every((m) => m.meta.dicom)) {
    const volume = dicomVolume(metas);
    if (volume.ok) return { geometry: volume.geometry };
    const volumes = splitVolumes(metas);
    if (!volumes || volumes.length > MAX_VOLUMES) return {};
    const first = dicomVolume(volumes[0]?.assets ?? []);
    return {
      ...(first.ok ? { geometry: first.geometry } : {}),
      // splitVolumes gives two or more.
      volumes: volumes.map(({ key }) => key) as SeriesVolumes,
    };
  }
  if (metas.length === 1 && only?.volume) {
    const count = only.volumes ?? 1;
    return {
      geometry: only.volume,
      ...(count > 1 && count <= MAX_VOLUMES
        ? { volumes: Array.from({ length: count }, (_, index) => ({ index })) as SeriesVolumes }
        : {}),
    };
  }
  return {};
}

/** An asset's identity: its remapped SOP Instance UID, else the SHA-256 of its plaintext. */
export async function assetIdentity(bytes: ArrayBuffer, meta: AssetMeta): Promise<string> {
  const uid = meta.dicom?.sopInstanceUid;
  if (uid) return `uid:${uid}`;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `sha256:${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Which of a series' assets are the first with their identity (`keys[i]`, undefined while
 * unknown): byte-identical files of one series are one asset, stored once, so a series expects
 * as many assets as it has first ones.
 */
export function firstOfIdentity(keys: readonly (string | undefined)[]): boolean[] {
  const seen = new Set<string>();
  return keys.map((key) => {
    if (key === undefined || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
