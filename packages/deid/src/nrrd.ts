// NRRD de-identification (spec §7): only the geometry and encoding fields of the header stay;
// comments, key/value pairs and descriptive fields go. A detached header and its data file become
// one attached NRRD, so the data file's name goes too. The data bytes are copied unchanged.
import { ascii, concat, gunzip, gzip, latin1 } from "./bytes.ts";
import { DeidError } from "./errors.ts";
import type { FieldChange, FileDeidResult } from "./file.ts";

/** Fields kept, by their names lowercased without spaces (Teem accepts both spellings). */
const KEPT = new Set([
  "dimension",
  "type",
  "encoding",
  "endian",
  "sizes",
  "space",
  "spacedimension",
  "spacedirections",
  "spaceorigin",
  "spaceunits",
  "measurementframe",
  "kinds",
  "centers",
  "centerings",
  "spacings",
  "thicknesses",
  "axismins",
  "axismaxs",
  "units",
  "blocksize",
  "min",
  "max",
  "oldmin",
  "oldmax",
]);

const TYPE_SIZES = new Map(
  (
    [
      [1, "signed char,int8,int8_t,uchar,unsigned char,uint8,uint8_t"],
      [
        2,
        "short,short int,signed short,signed short int,int16,int16_t,ushort,unsigned short,unsigned short int,uint16,uint16_t",
      ],
      [4, "int,signed int,int32,int32_t,uint,unsigned int,uint32,uint32_t,float"],
      [
        8,
        "longlong,long long,long long int,signed long long,signed long long int,int64,int64_t,ulonglong,unsigned long long,unsigned long long int,uint64,uint64_t,double",
      ],
    ] as const
  ).flatMap(([size, names]) => names.split(",").map((name) => [name, size] as const)),
);

const ENCODINGS = new Map([
  ["raw", "raw"],
  ["txt", "text"],
  ["text", "text"],
  ["ascii", "text"],
  ["hex", "hex"],
  ["gz", "gzip"],
  ["gzip", "gzip"],
  ["bz2", "bzip2"],
  ["bzip2", "bzip2"],
]);

const invalid = (message: string) => new DeidError("format", message);

interface Line {
  readonly text: string;
  /** Field name lowercased without spaces; undefined for comments and key/value pairs. */
  readonly field?: string;
  /** The key of a key/value pair, or the field's name as written. */
  readonly name: string;
  readonly value: string;
}

interface Header {
  readonly magic: string;
  readonly lines: readonly Line[];
  readonly fields: ReadonlyMap<string, string>;
  /** Where the data of an attached NRRD starts: after the header's empty line. */
  readonly dataAt?: number;
}

function readHeader(file: Uint8Array): Header {
  const lines: Line[] = [];
  const fields = new Map<string, string>();
  let magic: string | undefined;
  let at = 0;
  let dataAt: number | undefined;
  while (at < file.length) {
    const newline = file.indexOf(0x0a, at);
    const end = newline === -1 ? file.length : newline;
    const text = latin1(file.subarray(at, end)).replace(/\r$/, "");
    at = end + 1;
    if (magic === undefined) {
      if (!/^NRRD000[1-9]$/.test(text)) throw invalid("Not an NRRD file");
      magic = text;
    } else if (text === "") {
      dataAt = at;
      break;
    } else if (text.startsWith("#")) {
      lines.push({ text, name: "comment", value: "" });
    } else {
      const pair = text.indexOf(":=");
      const colon = text.indexOf(": ");
      if (pair > 0 && (colon === -1 || pair < colon)) {
        lines.push({ text, name: text.slice(0, pair), value: "" });
      } else if (colon > 0) {
        const name = text.slice(0, colon);
        const field = name.toLowerCase().replaceAll(" ", "");
        const value = text.slice(colon + 2).trim();
        if (fields.has(field)) throw invalid(`Repeated field ${name}`);
        fields.set(field, value);
        lines.push({ text, field, name, value });
      } else {
        throw invalid("Not an NRRD header line");
      }
    }
  }
  if (magic === undefined) throw invalid("Not an NRRD file");
  return { magic, lines, fields, dataAt };
}

function dataFileName(fields: ReadonlyMap<string, string>): string | undefined {
  const name = fields.get("datafile");
  if (name !== undefined && (name === "LIST" || name.startsWith("LIST ") || name.includes("%"))) {
    throw invalid("Data split over several files is not supported");
  }
  return name;
}

/**
 * The data file a detached NRRD header (`.nhdr`) names, relative to the header's folder, for the
 * caller to pass to {@link deidentifyNrrd}; undefined for an attached NRRD.
 */
export function nrrdDataFile(header: Uint8Array): string | undefined {
  return dataFileName(readHeader(header).fields);
}

/**
 * De-identifies an attached NRRD, or a detached header with its data file. The result is always
 * one attached NRRD in the header's byte order and encoding.
 */
export async function deidentifyNrrd(
  file: Uint8Array,
  dataFile?: Uint8Array,
): Promise<FileDeidResult> {
  const header = readHeader(file);
  const changes: FieldChange[] = [];
  let data: Uint8Array;
  if (dataFileName(header.fields) === undefined) {
    if (dataFile) throw invalid("An attached NRRD has no separate data file");
    if (header.dataAt === undefined) throw invalid("The NRRD has no data");
    data = file.subarray(header.dataAt);
  } else {
    if (!dataFile) throw invalid("The detached header's data file is missing");
    data = dataFile;
    changes.push({ field: "data file", action: "X" });
  }

  const encoding = ENCODINGS.get((header.fields.get("encoding") ?? "").toLowerCase());
  if (encoding === undefined) throw invalid("Unknown or missing encoding");
  const lineSkip = skip(header.fields.get("lineskip"), 0);
  const byteSkip = skip(header.fields.get("byteskip"), -1);
  let kept: Uint8Array;
  if (encoding === "raw") {
    // Only the data stays: skipped bytes can be another format's header.
    const size = rawSize(header.fields);
    let start = 0;
    for (let line = 0; line < lineSkip; line++) {
      const newline = data.indexOf(0x0a, start);
      if (newline === -1) throw invalid("line skip passes the end of the data");
      start = newline + 1;
    }
    start = byteSkip === -1 ? data.length - size : start + byteSkip;
    if (start < 0 || data.length < start + size) throw invalid("The data is truncated");
    kept = data.subarray(start, start + size);
    if (start > 0) changes.push({ field: "skipped data", action: "X" });
    if (data.length > start + size) changes.push({ field: "trailing data", action: "X" });
  } else {
    if (lineSkip !== 0 || byteSkip !== 0) {
      throw invalid("line skip and byte skip are supported with raw encoding only");
    }
    // Recompressing drops the gzip header's file name, comment and time.
    kept =
      encoding === "gzip"
        ? await gzip(
            await gunzip(data).catch(() => {
              throw invalid("The gzip stream is corrupt");
            }),
          )
        : data;
  }

  const lines = [header.magic];
  for (const line of header.lines) {
    if (line.field !== undefined && KEPT.has(line.field)) lines.push(line.text);
    else if (!["datafile", "lineskip", "byteskip"].includes(line.field ?? "")) {
      changes.push({ field: line.name, action: "X" });
    }
  }
  return { bytes: concat([ascii(`${lines.join("\n")}\n\n`), kept]), riskFlags: [], changes };
}

function skip(value: string | undefined, min: number): number {
  if (value === undefined) return 0;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min) throw invalid("Invalid line skip or byte skip");
  return n;
}

function rawSize(fields: ReadonlyMap<string, string>): number {
  const type = (fields.get("type") ?? "").toLowerCase().replace(/\s+/g, " ");
  const size =
    type === "block" ? Number(fields.get("blocksize")) : (TYPE_SIZES.get(type) ?? Number.NaN);
  const sizes = (fields.get("sizes") ?? "").split(/\s+/).map(Number);
  if (!(size >= 1) || !sizes.every((n) => Number.isSafeInteger(n) && n >= 1)) {
    throw invalid("Invalid type or sizes");
  }
  return sizes.reduce((product, n) => product * n, size);
}
