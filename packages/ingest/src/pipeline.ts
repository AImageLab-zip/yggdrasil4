/**
 * The ingest pipeline of the built-in imaging plugins (spec §5, §7): it runs in an ingest
 * worker, parses and groups the files routed to the plugin, and de-identifies them with
 * `@yggdrasil/deid`, keeping plaintext in memory.
 *
 * Grouping: DICOM files group by Patient ID, Study and Series Instance UID, one asset per
 * instance. Other formats name no patient, so each file is a series of its own, and the folder
 * that holds it stands for the patient and the study (`BraTS_001/BraTS_001_t1.nii.gz`); loose
 * files share one patient and study. A detached NRRD header and its data file are one asset.
 */
import {
  deidentifyJpeg,
  deidentifyNifti,
  deidentifyNrrd,
  deidentifyPart10,
  deidentifyPng,
  dicomReceipt,
  fileReceipt,
  importUidKey,
  nrrdDataFile,
  readPart10,
} from "@yggdrasil/deid";
import type {
  AssetChange,
  AssetReview,
  FileProbe,
  IngestContext,
  IngestPipeline,
  PreparedAsset,
  ScannedSeries,
} from "@yggdrasil/plugin-api";
import { transfer } from "@yggdrasil/plugin-api/rpc";
import type { AssetMeta } from "@yggdrasil/specs";
import {
  acceptRules,
  type FileFormat,
  type IngestConfig,
  isGzip,
  isNrrd,
  isNrrdData,
} from "./accept.ts";
import { type DicomFileInfo, fileInfo, seriesOf, structureOf, studyOf } from "./dicom.ts";
import { candidateEntries, deidOf, matchEntry, matchSequence } from "./match.ts";

/** Why a file the plugin was given is not ingested (`ScanResult.rejected`). */
export type RejectCode =
  /** Not a file of the plugin's formats. */
  | "format"
  /** Not a valid file of its format. */
  | "unreadable"
  /** A DICOM Modality the plugin does not take. */
  | "modality"
  /** The same DICOM instance again. */
  | "duplicate"
  /** No manifest entry takes its format. */
  | "no-entry"
  /** A detached NRRD header whose data file is not among the files, or a data file no header names. */
  | "nrrd-data";

const MEDIA_TYPES: Readonly<Record<FileFormat, string>> = {
  dicom: "application/dicom",
  nifti: "application/octet-stream",
  nrrd: "application/octet-stream",
  png: "image/png",
  jpeg: "image/jpeg",
};

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The bytes of `bytes` as a buffer of their own, ready to transfer. */
function ownBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.slice().buffer as ArrayBuffer);
}

/** Changes listed once each, in the order de-identification made them. */
function unique(changes: readonly AssetChange[]): AssetChange[] {
  const seen = new Set<string>();
  return changes.filter(({ field, action }) => {
    const key = `${action} ${field}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function createIngest(config: IngestConfig): IngestPipeline {
  const rules = acceptRules(config);
  let files: readonly File[] = [];
  let paths: readonly string[] = [];
  const uidKeys = new Map<string, Promise<CryptoKey>>();

  const read = async (index: number) => {
    const file = files[index];
    if (!file) throw new Error(`No file ${index}`);
    return new Uint8Array(await file.arrayBuffer());
  };

  function uidKey(secret: Uint8Array): Promise<CryptoKey> {
    const id = Array.from(secret, (byte) => byte.toString(16).padStart(2, "0")).join("");
    let key = uidKeys.get(id);
    if (!key) {
      key = importUidKey(secret);
      uidKeys.set(id, key);
    }
    return key;
  }

  async function dicomSettings(context: IngestContext) {
    const { profile, options } = deidOf(context.entry);
    return {
      profile,
      options,
      uidKey: await uidKey(context.uidKey),
      dateShiftDays: context.dateShiftDays,
      pseudonym: context.pseudonym,
    };
  }

  /** De-identifies one asset of a series: its bytes, what changed, and its metadata. */
  async function deidentifyAsset(
    series: ScannedSeries,
    index: number,
    context: IngestContext,
  ): Promise<{ bytes: Uint8Array; changes: AssetChange[]; meta: AssetMeta }> {
    const asset = series.assets[index];
    const [first, second] = asset ?? [];
    if (first === undefined) throw new Error(`No asset ${index} in ${series.key}`);
    const format = series.format as FileFormat;
    const meta = { kind: "asset" as const, format, mediaType: MEDIA_TYPES[format] };
    const input = await read(first);
    switch (format) {
      case "dicom": {
        const result = await deidentifyPart10(input, await dicomSettings(context));
        return {
          bytes: new Uint8Array(result.bytes),
          changes: result.changes.map(({ path, keyword, action, value }) => ({
            field: keyword || path,
            action,
            ...(value === undefined ? {} : { value }),
          })),
          meta: { ...meta, dicom: structureOf(result.dataset.dict) },
        };
      }
      case "nifti": {
        const result = await deidentifyNifti(input);
        const mediaType = isGzip(result.bytes) ? "application/gzip" : meta.mediaType;
        return { bytes: result.bytes, changes: result.changes, meta: { ...meta, mediaType } };
      }
      case "nrrd": {
        const data = second === undefined ? undefined : await read(second);
        const result = await deidentifyNrrd(input, data);
        return { bytes: result.bytes, changes: result.changes, meta };
      }
      case "png":
      case "jpeg": {
        const result = format === "png" ? deidentifyPng(input) : deidentifyJpeg(input);
        const { width, height, orientation } = result;
        const image = {
          ...(width && height ? { width, height } : {}),
          ...(orientation ? { orientation } : {}),
        };
        return { bytes: result.bytes, changes: result.changes, meta: { ...meta, image } };
      }
    }
  }

  return {
    open(opened, openedPaths) {
      files = opened;
      paths = opened.map((file, i) => openedPaths[i] || file.name);
    },

    async scan(entries) {
      const rejected: { file: number; code: RejectCode }[] = [];
      const dicom = new Map<string, { info: DicomFileInfo; files: number[]; bytes: number }>();
      const order = new Map<number, number>();
      const instances = new Set<string>();
      const singles: { file: number; format: FileFormat; files: number[] }[] = [];
      const nrrdData = new Map<string, number>();
      const pairedData = new Set<number>();
      const nrrdHeaders: number[] = [];

      for (const [index, file] of files.entries()) {
        const head = new Uint8Array(await file.slice(0, 16 * 1024).arrayBuffer());
        const probe: FileProbe = { name: file.name, size: file.size, head };
        const format = rules.find((rule) => rule.matches(probe))?.format as FileFormat | undefined;
        if (!format) {
          rejected.push({ file: index, code: "format" });
          continue;
        }
        if (format === "nrrd") {
          if (isNrrd(head)) nrrdHeaders.push(index);
          else if (isNrrdData(file.name)) nrrdData.set(paths[index] ?? file.name, index);
          continue;
        }
        if (format !== "dicom") {
          singles.push({ file: index, format, files: [index] });
          continue;
        }
        let info: DicomFileInfo;
        try {
          info = fileInfo(readPart10(await read(index), true).dict);
        } catch {
          rejected.push({ file: index, code: "unreadable" });
          continue;
        }
        if (!config.dicomModalities.includes(info.modality ?? "")) {
          rejected.push({ file: index, code: "modality" });
          continue;
        }
        if (info.instance !== undefined) {
          if (instances.has(info.instance)) {
            rejected.push({ file: index, code: "duplicate" });
            continue;
          }
          instances.add(info.instance);
        }
        const key = JSON.stringify([info.patient, info.study, info.series]);
        const group = dicom.get(key) ?? { info, files: [], bytes: 0 };
        group.files.push(index);
        group.bytes += file.size;
        order.set(index, info.order);
        // A series' flags are those of all its files.
        const flags = new Set([...group.info.riskFlags, ...info.riskFlags]);
        dicom.set(key, { ...group, info: { ...group.info, riskFlags: [...flags].sort() } });
      }

      for (const index of nrrdHeaders) {
        const path = paths[index] ?? "";
        let dataName: string | undefined;
        try {
          dataName = nrrdDataFile(await read(index));
        } catch {
          rejected.push({ file: index, code: "unreadable" });
          continue;
        }
        if (dataName === undefined) {
          singles.push({ file: index, format: "nrrd", files: [index] });
          continue;
        }
        const folder = folderOf(path);
        const data = nrrdData.get(folder ? `${folder}/${dataName}` : dataName);
        if (data === undefined) {
          rejected.push({ file: index, code: "nrrd-data" });
          continue;
        }
        pairedData.add(data);
        singles.push({ file: index, format: "nrrd", files: [index, data] });
      }
      for (const index of nrrdData.values()) {
        if (!pairedData.has(index)) rejected.push({ file: index, code: "nrrd-data" });
      }

      const series: ScannedSeries[] = [];
      const assign = (
        format: FileFormat,
        label: string,
        dicomModality: string | undefined,
        groupFiles: readonly number[],
      ) => {
        const candidates = candidateEntries(entries, format);
        const entry = matchEntry(candidates, dicomModality);
        if (!entry) {
          for (const file of groupFiles) rejected.push({ file, code: "no-entry" });
          return undefined;
        }
        const sequence = matchSequence(label, entry.sequences);
        return {
          modality: entry.id,
          entries: candidates.map(({ id }) => id),
          ...(sequence ? { sequence } : {}),
        };
      };

      for (const [key, group] of dicom) {
        const sorted = [...group.files].sort(
          (a, b) =>
            (order.get(a) ?? 0) - (order.get(b) ?? 0) ||
            (paths[a] ?? "").localeCompare(paths[b] ?? ""),
        );
        const assigned = assign("dicom", group.info.label, group.info.modality, sorted);
        if (!assigned) continue;
        series.push({
          key: `dicom ${key}`,
          patient: group.info.patient,
          study: group.info.study,
          ...assigned,
          format: "dicom",
          assets: sorted.map((file) => [file]),
          bytes: group.bytes,
          label: group.info.label,
          riskFlags: group.info.riskFlags,
        });
      }

      for (const single of singles.sort((a, b) => a.file - b.file)) {
        const path = paths[single.file] ?? "";
        const folder = folderOf(path);
        const label = baseName(path);
        const assigned = assign(single.format, label, undefined, single.files);
        if (!assigned) continue;
        series.push({
          key: `file ${single.file}`,
          patient: folder ? baseName(folder) : null,
          study: folder,
          ...assigned,
          format: single.format,
          assets: [single.files],
          bytes: single.files.reduce((sum, file) => sum + (files[file]?.size ?? 0), 0),
          label,
          riskFlags: single.format === "png" || single.format === "jpeg" ? ["photo"] : [],
        });
      }
      return { series, rejected: rejected.sort((a, b) => a.file - b.file) };
    },

    async describe(series, context) {
      const { profile, options } = deidOf(context.entry);
      if (series.format !== "dicom") {
        return {
          study: {},
          meta: { kind: "series" },
          receipt: fileReceipt(profile, series.riskFlags),
        };
      }
      const first = series.assets[0]?.[0];
      if (first === undefined) throw new Error(`No asset in ${series.key}`);
      const { dataset } = await deidentifyPart10(await read(first), await dicomSettings(context));
      return {
        study: studyOf(dataset.dict),
        meta: seriesOf(dataset.dict),
        receipt: dicomReceipt(options, series.riskFlags),
      };
    },

    async review(series, context) {
      const reviews: AssetReview[] = [];
      for (const [index, asset] of series.assets.entries()) {
        const { changes } = await deidentifyAsset(series, index, context);
        reviews.push({
          files: asset.map((file) => paths[file] ?? ""),
          changes: unique(changes),
        });
      }
      return reviews;
    },

    async prepare(series, index, context): Promise<PreparedAsset> {
      const { bytes, meta } = await deidentifyAsset(series, index, context);
      const buffer = ownBuffer(bytes);
      return transfer({ bytes: buffer, meta }, [buffer]);
    },
  };
}
