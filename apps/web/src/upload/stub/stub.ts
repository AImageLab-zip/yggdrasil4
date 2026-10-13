/**
 * A stub modality ingest for tests (WP-21): it exercises the ingest seam end to end without
 * parsing a real format. Builds with `VITE_YGG_STUB_INGEST=1` (the E2E web server) put it in
 * front of the built-in plugins' real ingest (WP-22): stub files go to the stub, others to the
 * plugin.
 *
 * A stub file is `YGG-STUB 1`, a newline, a JSON header line, then the payload:
 *
 *     YGG-STUB 1
 *     {"format":"dicom","modality":"ct","patient":"MRN-1","study":"S1","series":"A","date":"2024-03-01"}
 *     <payload bytes>
 *
 * Files group by patient, study and series; each file is one asset whose plaintext is the
 * payload. "De-identification" drops the header, moves `date` by the patient's date shift into
 * the study's metadata and names the entry's profile in the receipt.
 */
import type {
  AcceptRule,
  FileProbe,
  IngestPipeline,
  ModalityPlugin,
  ScannedSeries,
  ScanResult,
} from "@yggdrasil/plugin-api";
import { transfer } from "@yggdrasil/plugin-api/rpc";

const MAGIC = "YGG-STUB 1\n";
/** The magic and the header line fit in this many bytes. */
const HEAD_BYTES = 4096;

export interface StubHeader {
  readonly format: string;
  readonly modality: string;
  readonly patient?: string;
  readonly study: string;
  readonly series: string;
  /** The real study date, `YYYY-MM-DD`; shifted by the patient's date shift. */
  readonly date?: string;
  /** Uploaded as the series description. */
  readonly description?: string;
}

/** The header of a stub file from its first bytes, and where its payload starts. */
export function stubHeader(head: Uint8Array): { header: StubHeader; payload: number } | null {
  const text = new TextDecoder().decode(head.subarray(0, HEAD_BYTES));
  if (!text.startsWith(MAGIC)) return null;
  const end = text.indexOf("\n", MAGIC.length);
  if (end === -1) return null;
  try {
    const header = JSON.parse(text.slice(MAGIC.length, end)) as StubHeader;
    if (typeof header.format !== "string" || typeof header.modality !== "string") return null;
    const payload = new TextEncoder().encode(text.slice(0, end + 1)).length;
    return { header, payload };
  } catch {
    return null;
  }
}

/** Builds a stub file's bytes (for tests). */
export function stubFile(header: StubHeader, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const head = new TextEncoder().encode(`${MAGIC}${JSON.stringify(header)}\n`);
  const bytes = new Uint8Array(head.length + payload.length);
  bytes.set(head);
  bytes.set(payload, head.length);
  return bytes;
}

/** `date` moved by `days` (whole days, UTC; negative into the past). */
function shiftDate(date: string, days: number): string | undefined {
  const time = Date.parse(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(time)) return undefined;
  return new Date(time + days * 86_400_000).toISOString().slice(0, 10);
}

/** Accept rules for each of the plugin's formats: stub files naming that format. */
export function stubRules(formats: readonly string[]): AcceptRule[] {
  return formats.map((format) => ({
    format,
    headBytes: HEAD_BYTES,
    matches: (probe: FileProbe) => stubHeader(probe.head)?.header.format === format,
  }));
}

/** The stub pipeline, as its worker serves it. */
export function createStubIngest(): IngestPipeline {
  let files: readonly File[] = [];
  let paths: readonly string[] = [];
  const headers = new Map<number, { header: StubHeader; payload: number }>();

  async function read(index: number) {
    const known = headers.get(index);
    if (known) return known;
    const file = files[index];
    if (!file) throw new Error(`no file ${index}`);
    const parsed = stubHeader(new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer()));
    if (parsed) headers.set(index, parsed);
    return parsed;
  }

  return {
    open(opened, openedPaths) {
      files = opened;
      paths = openedPaths;
      headers.clear();
    },

    async scan(entries) {
      const groups = new Map<string, { header: StubHeader; files: number[]; bytes: number }>();
      const rejected: { file: number; code: string }[] = [];
      for (let index = 0; index < files.length; index++) {
        const parsed = await read(index);
        if (!parsed) {
          rejected.push({ file: index, code: "malformed" });
          continue;
        }
        const { header } = parsed;
        if (!entries.some((entry) => entry.id === header.modality)) {
          rejected.push({ file: index, code: "unknown-modality" });
          continue;
        }
        const key = JSON.stringify([header.patient ?? null, header.study, header.series]);
        const group = groups.get(key) ?? { header, files: [], bytes: 0 };
        group.files.push(index);
        group.bytes += files[index]?.size ?? 0;
        groups.set(key, group);
      }
      const series: ScannedSeries[] = [...groups].map(([key, group]) => {
        const byName = [...group.files].sort((a, b) =>
          (files[a]?.name ?? "").localeCompare(files[b]?.name ?? ""),
        );
        return {
          key,
          patient: group.header.patient ?? null,
          study: group.header.study,
          modality: group.header.modality,
          entries: [group.header.modality],
          format: group.header.format,
          assets: byName.map((file) => [file]),
          bytes: group.bytes,
          label: group.header.description ?? group.header.series,
          riskFlags: [],
        };
      });
      return { series, rejected };
    },

    async describe(series, context) {
      const first = series.assets[0]?.[0];
      const parsed = first === undefined ? null : await read(first);
      const date = parsed?.header.date;
      const description = parsed?.header.description;
      return {
        study: date ? { date: shiftDate(date, context.dateShiftDays) } : {},
        meta: { kind: "series", ...(description ? { description } : {}) },
        receipt: {
          profile: { id: context.entry.deid?.profile ?? "strip-metadata", version: 1 },
          options: [],
          tool: { name: "@yggdrasil/web stub ingest", version: "0.0.0" },
          riskFlags: [],
        },
      };
    },

    async review(series) {
      return series.assets.map((asset) => ({
        files: asset.map((file) => paths[file] ?? ""),
        changes: [{ field: "stub header", action: "X" as const }],
      }));
    },

    async identify(series) {
      return series.assets.map(() => null);
    },

    async preview() {
      throw Object.assign(new Error("Stub files have no pixels"), { code: "no-preview" });
    },

    async prepare(series, index) {
      const file = files[series.assets[index]?.[0] ?? -1];
      const parsed = file && (await read(series.assets[index]?.[0] ?? -1));
      if (!file || !parsed) throw new Error(`no asset ${index} in ${series.key}`);
      const bytes = (await file.arrayBuffer()).slice(parsed.payload);
      return transfer(
        {
          bytes,
          meta: { kind: "asset", format: series.format, mediaType: "application/octet-stream" },
        },
        [bytes],
      );
    },
  };
}

/**
 * `real` with the stub in front: stub files go to the stub, others to `real`. Series keys say
 * which pipeline found them; a file is rejected only when neither took it.
 */
export function withStub(real: IngestPipeline): IngestPipeline {
  const stub = createStubIngest();
  const of = (series: ScannedSeries) => {
    const space = series.key.indexOf(" ");
    const pipeline = series.key.slice(0, space) === "stub" ? stub : real;
    return { pipeline, series: { ...series, key: series.key.slice(space + 1) } };
  };
  return {
    async open(opened, openedPaths) {
      await Promise.all([stub.open(opened, openedPaths), real.open(opened, openedPaths)]);
    },
    async scan(entries, progress): Promise<ScanResult> {
      // Both post the files they are done with; the real pipeline looks at every file.
      const [fromStub, fromReal] = await Promise.all([
        stub.scan(entries),
        real.scan(entries, progress),
      ]);
      const prefixed = (prefix: string, result: ScanResult) =>
        result.series.map((series) => ({ ...series, key: `${prefix} ${series.key}` }));
      const series = [...prefixed("stub", fromStub), ...prefixed("real", fromReal)];
      const taken = new Set(series.flatMap((item) => item.assets.flat()));
      const rejected = new Map<number, string>();
      for (const { file, code } of [...fromReal.rejected, ...fromStub.rejected]) {
        if (!taken.has(file) && !rejected.has(file)) rejected.set(file, code);
      }
      return { series, rejected: [...rejected].map(([file, code]) => ({ file, code })) };
    },
    describe: (series, context) => {
      const target = of(series);
      return target.pipeline.describe(target.series, context);
    },
    review: (series, context) => {
      const target = of(series);
      return target.pipeline.review(target.series, context);
    },
    prepare: (series, index, context) => {
      const target = of(series);
      return target.pipeline.prepare(target.series, index, context);
    },
    identify: (series, context) => {
      const target = of(series);
      return target.pipeline.identify(target.series, context);
    },
    preview: (series, index) => {
      const target = of(series);
      return target.pipeline.preview(target.series, index);
    },
  };
}

/** `plugin` taking stub files too, through a worker that serves `withStub` of its ingest. */
export function withStubIngest(plugin: ModalityPlugin): ModalityPlugin {
  return {
    ...plugin,
    accept: [
      ...stubRules(plugin.descriptor.formats.map((format) => format.id)),
      ...(plugin.accept ?? []),
    ],
    ingest: () =>
      new Worker(new URL("./worker.ts", import.meta.url), {
        type: "module",
        name: `ygg-stub ${plugin.descriptor.id}`,
      }),
  };
}
