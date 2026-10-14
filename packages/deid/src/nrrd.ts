// NRRD de-identification (spec §7): the header is written again from the parsed and checked values
// of its geometry and encoding fields; comments, key/value pairs, descriptive fields and anything
// that does not parse go (review finding L3). The data keeps exactly the declared voxels: raw
// bytes are copied, gzip data is inflated (bounded) and recompressed, text data is parsed and
// written again, and hex data becomes raw bytes (WP-68). A detached header and its data files (one,
// or several: `data file: LIST` and `%d` name patterns) become one attached NRRD, so the data
// files' names go too.
import { ascii, concat, gunzip, gzip, INFLATE_SLACK, latin1 } from "./bytes.ts";
import { DeidError } from "./errors.ts";
import type { FieldChange, FileDeidResult } from "./file.ts";

const invalid = (message: string) => new DeidError("format", message);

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

/** Teem's named spaces, and how many axes each has. */
const SPACES = new Map([
  ...["right-anterior-superior", "ras", "left-anterior-superior", "las"].map(
    (s) => [s, 3] as const,
  ),
  ...["left-posterior-superior", "lps", "scanner-xyz", "3d-right-handed", "3d-left-handed"].map(
    (s) => [s, 3] as const,
  ),
  ...[
    "right-anterior-superior-time",
    "rast",
    "left-anterior-superior-time",
    "last",
    "left-posterior-superior-time",
    "lpst",
    "scanner-xyz-time",
    "3d-right-handed-time",
    "3d-left-handed-time",
  ].map((s) => [s, 4] as const),
]);

/** Teem's axis kinds. */
const KINDS = new Set(
  [
    "domain",
    "space",
    "time",
    "list",
    "point",
    "vector",
    "covariant-vector",
    "normal",
    "stub",
    "scalar",
    "complex",
    "2-vector",
    "3-color",
    "rgb-color",
    "hsv-color",
    "xyz-color",
    "4-color",
    "rgba-color",
    "3-vector",
    "3-gradient",
    "3-normal",
    "4-vector",
    "quaternion",
    "2d-symmetric-matrix",
    "2d-masked-symmetric-matrix",
    "2d-matrix",
    "2d-masked-matrix",
    "3d-symmetric-matrix",
    "3d-masked-symmetric-matrix",
    "3d-matrix",
    "3d-masked-matrix",
    "???",
    "none",
  ].map((kind) => kind.toLowerCase()),
);

const CENTERS = new Set(["cell", "node", "???", "none"]);

/**
 * Units `units` and `space units` may name; any other text goes with its field. Lengths, times,
 * angles and frequencies, as imaging tools write them.
 */
const UNITS = new Set([
  "",
  "m",
  "cm",
  "mm",
  "um",
  "µm",
  "μm",
  "micron",
  "microns",
  "nm",
  "s",
  "sec",
  "ms",
  "msec",
  "us",
  "µs",
  "μs",
  "usec",
  "ns",
  "min",
  "h",
  "hz",
  "khz",
  "mhz",
  "deg",
  "degree",
  "degrees",
  "rad",
  "radian",
  "radians",
  "1",
]);

/** A number as NRRD writes one: decimal or exponent notation, or NaN and infinities. */
const NUMBER = /^[+-]?(?:\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|nan|inf|infinity)$/i;

interface Line {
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
  /** The file names after `data file: LIST`, one per line to the header's end. */
  readonly list: readonly string[];
}

function readHeader(file: Uint8Array): Header {
  const lines: Line[] = [];
  const fields = new Map<string, string>();
  let magic: string | undefined;
  let at = 0;
  let dataAt: number | undefined;
  let list: string[] | undefined;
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
    } else if (list) {
      // `data file: LIST`: the header's remaining lines name the data files.
      if (list.length >= MAX_DATA_FILES) throw invalid("Too many data files");
      list.push(text);
    } else if (text.startsWith("#")) {
      lines.push({ name: "comment", value: "" });
    } else {
      const pair = text.indexOf(":=");
      const colon = text.indexOf(": ");
      if (pair > 0 && (colon === -1 || pair < colon)) {
        lines.push({ name: text.slice(0, pair), value: "" });
      } else if (colon > 0) {
        const name = text.slice(0, colon);
        const field = name.toLowerCase().replaceAll(" ", "");
        const value = text.slice(colon + 2);
        if (fields.has(field)) throw invalid(`Repeated field ${name}`);
        fields.set(field, value);
        lines.push({ field, name, value });
        if (field === "datafile" && /^LIST(?: |$)/.test(value)) list = [];
      } else {
        throw invalid("Not an NRRD header line");
      }
    }
  }
  if (magic === undefined) throw invalid("Not an NRRD file");
  if (list && list.length === 0) throw invalid("data file: LIST names no file");
  return { magic, lines, fields, dataAt, list: list ?? [] };
}

/** The most data files one header may name. */
const MAX_DATA_FILES = 65536;

interface DataFiles {
  readonly names: readonly string[];
  /** The dimension of each file's slab: the first `subdim` axes (all of them for one file). */
  readonly subdim?: number;
}

/**
 * The data files of a detached header: one name, a `LIST [subdim]` of names, or a name pattern
 * `<format> <min> <max> <step> [subdim]` whose one `%d` (`%03d`, `%3d`) takes each number from
 * min to max by step.
 */
function dataFiles(header: Header): DataFiles | undefined {
  const value = header.fields.get("datafile");
  if (value === undefined) return undefined;
  const subdimOf = (word: string | undefined) =>
    word === undefined ? undefined : integer(word, "data file subdimension", 1);
  if (/^LIST(?: |$)/.test(value)) {
    const [, subdim, ...rest] = value.split(/ +/);
    if (rest.length > 0) throw invalid("Invalid data file");
    return { names: header.list, subdim: subdimOf(subdim) };
  }
  if (!value.includes("%")) {
    if (hasControl(value) || value.trim() === "") throw invalid("Invalid data file");
    return { names: [value] };
  }
  // The pattern may hold spaces (names do); its numbers are the line's last three or four words.
  const parts = /^(.+?) +([+-]?\d+) +([+-]?\d+) +([+-]?\d+)(?: +(\d+))? *$/.exec(value);
  const [, format = "", min, max, step, subdim] = parts ?? [];
  const pattern = /^([^%]*)%(0?)(\d*)d([^%]*)$/.exec(format);
  if (!pattern || hasControl(format)) throw invalid("Invalid data file");
  const [, before = "", zero, width, after = ""] = pattern;
  const from = integer(min, "data file", Number.MIN_SAFE_INTEGER);
  const to = integer(max, "data file", Number.MIN_SAFE_INTEGER);
  const by = integer(step, "data file", Number.MIN_SAFE_INTEGER);
  if (by === 0 || (to - from) / by < 0) throw invalid("Invalid data file");
  if (Math.floor((to - from) / by) + 1 > MAX_DATA_FILES) throw invalid("Too many data files");
  const names: string[] = [];
  for (let n = from; by > 0 ? n <= to : n >= to; n += by) {
    const digits = String(Math.abs(n)).padStart(
      Math.max(0, Number(width || 0) - (n < 0 ? 1 : 0)),
      zero ? "0" : " ",
    );
    names.push(`${before}${n < 0 ? "-" : ""}${digits}${after}`);
  }
  return { names, subdim: subdimOf(subdim) };
}

/**
 * The data files a detached NRRD header (`.nhdr`) names, in order and relative to the header's
 * folder, for the caller to pass to {@link deidentifyNrrd}; undefined for an attached NRRD.
 */
export function nrrdDataFiles(header: Uint8Array): string[] | undefined {
  const names = dataFiles(readHeader(header))?.names;
  return names ? [...names] : undefined;
}

/**
 * The encoding an NRRD header declares, by its canonical name (`raw`, `text`, `hex`, `gzip`,
 * `bzip2`), so a caller can explain a refusal; undefined when it names none we know.
 */
export function nrrdEncoding(header: Uint8Array): string | undefined {
  const value = readHeader(header).fields.get("encoding")?.trim().toLowerCase();
  return value === undefined ? undefined : ENCODINGS.get(value);
}

// --- Parsing values ---------------------------------------------------------------------------------

/** Whether `text` holds a control character (a carriage return, a tab…). */
const hasControl = (text: string) =>
  [...text].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);

/** Space-separated words; a carriage return, tab or other control character inside fails. */
function words(value: string, field: string): string[] {
  const trimmed = value.replace(/^ +| +$/g, "");
  if (hasControl(trimmed)) throw invalid(`Invalid ${field}`);
  return trimmed === "" ? [] : trimmed.split(/ +/);
}

function integer(text: string | undefined, field: string, min: number): number {
  const n = Number(text);
  if (text === undefined || !/^[+-]?\d+$/.test(text) || !Number.isSafeInteger(n) || n < min) {
    throw invalid(`Invalid ${field}`);
  }
  return n;
}

function number(text: string, field: string): string {
  if (!NUMBER.test(text)) throw invalid(`Invalid ${field}`);
  return text;
}

/** `(x,y,…)` with `size` numbers. */
function vector(text: string, size: number, field: string): string {
  const inner = /^\(([^()]*)\)$/.exec(text)?.[1];
  const values = inner?.split(",").map((v) => number(v.trim(), field));
  if (!values || values.length !== size) throw invalid(`Invalid ${field}`);
  return `(${values.join(",")})`;
}

/** Quoted strings, as `units` and `space units` hold them; undefined when one is not a unit. */
function units(value: string, size: number): string | undefined {
  if (hasControl(value)) return undefined;
  const quoted = [...value.trim().matchAll(/"([^"]*)"|(\S+)/g)];
  if (quoted.length !== size || quoted.some(([, inner]) => inner === undefined)) return undefined;
  const names = quoted.map(([, inner]) => inner as string);
  return names.every((name) => UNITS.has(name.toLowerCase()))
    ? names.map((name) => `"${name}"`).join(" ")
    : undefined;
}

interface Parsed {
  readonly dimension: number;
  readonly sizes: readonly number[];
  readonly elementSize: number;
  /** Type `block`: opaque elements of `block size` bytes. */
  readonly block: boolean;
  readonly encoding: string;
  /** Canonical lines of the fields kept, by field. */
  readonly kept: ReadonlyMap<string, string>;
  /** Fields dropped because their text is not what they may hold. */
  readonly dropped: ReadonlySet<string>;
}

/** Parses and checks the fields kept; fields that do not parse fail the file. */
function parseFields(fields: ReadonlyMap<string, string>): Parsed {
  const kept = new Map<string, string>();
  const dropped = new Set<string>();
  const get = (field: string) => fields.get(field);
  const one = (field: string) => {
    const [only, ...rest] = words(get(field) ?? "", field);
    if (only === undefined || rest.length > 0) throw invalid(`Invalid ${field}`);
    return only;
  };

  const dimension = integer(one("dimension"), "dimension", 1);
  if (dimension > 16) throw invalid("Invalid dimension");
  kept.set("dimension", `dimension: ${dimension}`);

  const type = words(get("type") ?? "", "type")
    .join(" ")
    .toLowerCase();
  const block = type === "block";
  let elementSize: number | undefined = TYPE_SIZES.get(type);
  if (block) {
    elementSize = integer(fields.has("blocksize") ? one("blocksize") : undefined, "block size", 1);
    kept.set("blocksize", `block size: ${elementSize}`);
  }
  if (elementSize === undefined) throw invalid("Unknown or missing type");
  kept.set("type", `type: ${type}`);

  const encodingName = one("encoding").toLowerCase();
  const encoding = ENCODINGS.get(encodingName);
  if (encoding === undefined) throw invalid("Unknown or missing encoding");
  if (encoding === "bzip2") {
    throw invalid("bzip2 encoding is not supported: save the volume as raw or gzip");
  }
  // Hex data is written as raw bytes (WP-68).
  kept.set("encoding", `encoding: ${encoding === "hex" ? "raw" : encodingName}`);

  if (fields.has("endian")) {
    const endian = one("endian").toLowerCase();
    if (endian !== "little" && endian !== "big") throw invalid("Invalid endian");
    kept.set("endian", `endian: ${endian}`);
  }

  const sizes = words(get("sizes") ?? "", "sizes").map((n) => integer(n, "sizes", 1));
  if (sizes.length !== dimension) throw invalid("Invalid type or sizes");
  kept.set("sizes", `sizes: ${sizes.join(" ")}`);

  // The world space: named, or only its dimension.
  let spaceSize: number | undefined;
  if (fields.has("space")) {
    if (fields.has("spacedimension")) throw invalid("Both space and space dimension");
    const space = words(get("space") ?? "", "space")
      .join(" ")
      .toLowerCase();
    spaceSize = SPACES.get(space);
    if (spaceSize === undefined) throw invalid("Unknown space");
    kept.set("space", `space: ${space}`);
  } else if (fields.has("spacedimension")) {
    spaceSize = integer(one("spacedimension"), "space dimension", 1);
    if (spaceSize > 16) throw invalid("Invalid space dimension");
    kept.set("spacedimension", `space dimension: ${spaceSize}`);
  }
  const needsSpace = (field: string) => {
    if (spaceSize === undefined) throw invalid(`${field} without a space`);
    return spaceSize;
  };

  if (fields.has("spacedirections")) {
    const size = needsSpace("space directions");
    const list = words(get("spacedirections") ?? "", "space directions").map((w) =>
      w.toLowerCase() === "none" ? "none" : vector(w, size, "space directions"),
    );
    if (list.length !== dimension) throw invalid("Invalid space directions");
    kept.set("spacedirections", `space directions: ${list.join(" ")}`);
  }
  if (fields.has("spaceorigin")) {
    const size = needsSpace("space origin");
    kept.set("spaceorigin", `space origin: ${vector(one("spaceorigin"), size, "space origin")}`);
  }
  if (fields.has("measurementframe")) {
    const size = needsSpace("measurement frame");
    const list = words(get("measurementframe") ?? "", "measurement frame").map((w) =>
      vector(w, size, "measurement frame"),
    );
    if (list.length !== size) throw invalid("Invalid measurement frame");
    kept.set("measurementframe", `measurement frame: ${list.join(" ")}`);
  }
  if (fields.has("spaceunits")) {
    const value = units(get("spaceunits") ?? "", needsSpace("space units"));
    if (value === undefined) dropped.add("spaceunits");
    else kept.set("spaceunits", `space units: ${value}`);
  }
  if (fields.has("units")) {
    const value = units(get("units") ?? "", dimension);
    if (value === undefined) dropped.add("units");
    else kept.set("units", `units: ${value}`);
  }

  const perAxis = (field: string, name: string, parse: (word: string) => string) => {
    if (!fields.has(field)) return;
    const list = words(get(field) ?? "", name).map(parse);
    if (list.length !== dimension) throw invalid(`Invalid ${name}`);
    kept.set(field, `${name}: ${list.join(" ")}`);
  };
  const kind = (word: string) => {
    if (!KINDS.has(word.toLowerCase())) throw invalid("Unknown kind");
    return word;
  };
  const center = (word: string) => {
    if (!CENTERS.has(word.toLowerCase())) throw invalid("Unknown center");
    return word.toLowerCase();
  };
  perAxis("kinds", "kinds", kind);
  perAxis("centers", "centers", center);
  perAxis("centerings", "centerings", center);
  for (const [field, name] of [
    ["spacings", "spacings"],
    ["thicknesses", "thicknesses"],
    ["axismins", "axis mins"],
    ["axismaxs", "axis maxs"],
  ] as const) {
    perAxis(field, name, (word) => number(word, name));
  }
  for (const [field, name] of [
    ["min", "min"],
    ["max", "max"],
    ["oldmin", "old min"],
    ["oldmax", "old max"],
  ] as const) {
    if (fields.has(field)) kept.set(field, `${name}: ${number(one(field), name)}`);
  }
  return { dimension, sizes, elementSize, block, encoding, kept, dropped };
}

// --- De-identification ------------------------------------------------------------------------------

/**
 * De-identifies an attached NRRD, or a detached header with its data files (in the order
 * {@link nrrdDataFiles} lists them). The result is always one attached NRRD in the header's byte
 * order and encoding, except hex data, which becomes raw.
 */
export async function deidentifyNrrd(
  file: Uint8Array,
  data?: Uint8Array | readonly Uint8Array[],
): Promise<FileDeidResult> {
  const header = readHeader(file);
  const given = data === undefined ? [] : data instanceof Uint8Array ? [data] : [...data];
  const changes: FieldChange[] = [];
  const parsed = parseFields(header.fields);
  const detached = dataFiles(header);
  let parts: Uint8Array[];
  let subdim = parsed.dimension;
  if (detached === undefined) {
    if (given.length > 0) throw invalid("An attached NRRD has no separate data file");
    if (header.dataAt === undefined) throw invalid("The NRRD has no data");
    parts = [file.subarray(header.dataAt)];
  } else {
    if (given.length !== detached.names.length) {
      throw invalid("The detached header's data files are missing");
    }
    parts = given;
    // One file holds everything; several hold slabs of the first `subdim` axes each.
    subdim =
      detached.subdim ?? (detached.names.length === 1 ? parsed.dimension : parsed.dimension - 1);
    if (subdim > parsed.dimension) throw invalid("Invalid data file subdimension");
    const files = parsed.sizes.slice(subdim).reduce((product, n) => product * n, 1);
    if (files !== parts.length) throw invalid("The data files do not match the sizes");
    changes.push({ field: parts.length === 1 ? "data file" : "data files", action: "X" });
  }

  const { encoding } = parsed;
  const count = parsed.sizes.slice(0, subdim).reduce((product, n) => product * n, 1);
  const size = count * parsed.elementSize;
  if (!Number.isSafeInteger(size * parts.length)) throw invalid("Invalid type or sizes");
  const lineSkip = skip(header.fields.get("lineskip"), 0);
  const byteSkip = skip(header.fields.get("byteskip"), -1);
  if (encoding !== "raw" && (lineSkip !== 0 || byteSkip !== 0)) {
    throw invalid("line skip and byte skip are supported with raw encoding only");
  }
  const once = new Set<string>();
  const note = (field: string) => {
    if (once.has(field)) return;
    once.add(field);
    changes.push({ field, action: "X" });
  };

  let kept: Uint8Array;
  if (encoding === "raw") {
    kept = concat(parts.map((part) => rawSlab(part, size, lineSkip, byteSkip, note)));
  } else if (encoding === "gzip") {
    // Exactly the declared voxels, recompressed: text inflated after them goes, and so do the
    // gzip header's file name, comment and time.
    const slabs: Uint8Array[] = [];
    for (const part of parts) {
      const inflated = await gunzip(part, size + INFLATE_SLACK);
      if (inflated.length < size) throw invalid("The data is truncated");
      if (inflated.length > size) note("trailing data");
      slabs.push(inflated.subarray(0, size));
    }
    kept = await gzip(concat(slabs));
  } else if (encoding === "text") {
    if (parsed.block) throw invalid("Block data cannot be text");
    const values = parts.flatMap((part) => {
      const { values: slab, rest } = textValues(part, count);
      if (rest) note("trailing data");
      return slab;
    });
    kept = ascii(`${rows(values, parsed.sizes[0] ?? 1, " ")}\n`);
  } else {
    kept = concat(
      parts.map((part) => {
        const { bytes, rest } = hexBytes(part, size);
        if (rest) note("trailing data");
        return bytes;
      }),
    );
  }

  const lines = [header.magic];
  for (const line of header.lines) {
    const canonical = line.field === undefined ? undefined : parsed.kept.get(line.field);
    if (canonical !== undefined) lines.push(canonical);
  }
  changes.push(...droppedLines(header, parsed));
  return { bytes: concat([ascii(`${lines.join("\n")}\n\n`), kept]), riskFlags: [], changes };
}

/** The header lines de-identification drops: those it does not rewrite in canonical form. */
function droppedLines(header: Header, parsed: Parsed): FieldChange[] {
  return header.lines.flatMap((line) =>
    (line.field !== undefined && parsed.kept.has(line.field)) ||
    ["datafile", "lineskip", "byteskip"].includes(line.field ?? "")
      ? []
      : [{ field: line.name, action: "X" as const }],
  );
}

/**
 * What {@link deidentifyNrrd} changes, from the header alone (the review, WP-106): `head` is the
 * start of the file, through the header's empty line for an attached NRRD; `sizes` are the data's
 * sizes in bytes (an attached NRRD's file size, a detached header's data files'). Skipped and
 * trailing bytes are listed for raw data, whose layout the sizes give; with other encodings,
 * trailing data is found only by decoding, so only the upload removes (and does not list) it.
 */
export function reviewNrrd(head: Uint8Array, sizes: readonly number[]): FieldChange[] {
  const header = readHeader(head);
  const parsed = parseFields(header.fields);
  const detached = dataFiles(header);
  const changes: FieldChange[] = [];
  let parts: number[];
  let subdim = parsed.dimension;
  if (detached === undefined) {
    if (header.dataAt === undefined) throw invalid("The NRRD has no data");
    parts = [(sizes[0] ?? 0) - header.dataAt];
  } else {
    if (sizes.length !== detached.names.length) {
      throw invalid("The detached header's data files are missing");
    }
    parts = [...sizes];
    subdim =
      detached.subdim ?? (detached.names.length === 1 ? parsed.dimension : parsed.dimension - 1);
    if (subdim > parsed.dimension) throw invalid("Invalid data file subdimension");
    const files = parsed.sizes.slice(subdim).reduce((product, n) => product * n, 1);
    if (files !== parts.length) throw invalid("The data files do not match the sizes");
    changes.push({ field: parts.length === 1 ? "data file" : "data files", action: "X" });
  }
  const count = parsed.sizes.slice(0, subdim).reduce((product, n) => product * n, 1);
  const size = count * parsed.elementSize;
  if (!Number.isSafeInteger(size * parts.length)) throw invalid("Invalid type or sizes");
  const lineSkip = skip(header.fields.get("lineskip"), 0);
  const byteSkip = skip(header.fields.get("byteskip"), -1);
  if (parsed.encoding !== "raw" && (lineSkip !== 0 || byteSkip !== 0)) {
    throw invalid("line skip and byte skip are supported with raw encoding only");
  }
  if (parsed.encoding === "raw") {
    const once = new Set<string>();
    for (const length of parts) {
      // Lines skipped are at least a byte each; what follows them is known only by reading.
      const start = byteSkip === -1 ? length - size : lineSkip + byteSkip;
      if (start < 0 || length < start + size) throw invalid("The data is truncated");
      if (start > 0) once.add("skipped data");
      if (lineSkip === 0 && length > start + size) once.add("trailing data");
    }
    for (const field of ["skipped data", "trailing data"]) {
      if (once.has(field)) changes.push({ field, action: "X" });
    }
  }
  changes.push(...droppedLines(header, parsed));
  return changes;
}

/** One file's raw voxels: skipped bytes (another format's header, say) and trailing ones go. */
function rawSlab(
  data: Uint8Array,
  size: number,
  lineSkip: number,
  byteSkip: number,
  note: (field: string) => void,
): Uint8Array {
  let start = 0;
  for (let line = 0; line < lineSkip; line++) {
    const newline = data.indexOf(0x0a, start);
    if (newline === -1) throw invalid("line skip passes the end of the data");
    start = newline + 1;
  }
  start = byteSkip === -1 ? data.length - size : start + byteSkip;
  if (start < 0 || data.length < start + size) throw invalid("The data is truncated");
  if (start > 0) note("skipped data");
  if (data.length > start + size) note("trailing data");
  return data.subarray(start, start + size);
}

/** Values joined by `separator`, `perRow` to a line. */
function rows(values: readonly string[], perRow: number, separator: string): string {
  const out: string[] = [];
  for (let at = 0; at < values.length; at += perRow) {
    out.push(values.slice(at, at + perRow).join(separator));
  }
  return out.join("\n");
}

/** The first `count` numbers of text data, and whether anything follows them. */
function textValues(data: Uint8Array, count: number): { values: string[]; rest: boolean } {
  const text = latin1(data);
  const values: string[] = [];
  const word = /[^\s,]+/g;
  let end = 0;
  while (values.length < count) {
    const match = word.exec(text);
    if (!match) throw invalid("The data is truncated");
    values.push(number(match[0], "text data"));
    end = word.lastIndex;
  }
  return { values, rest: /[^\s]/.test(text.slice(end)) };
}

/** The first `size` bytes of hex data, and whether anything follows them. */
function hexBytes(data: Uint8Array, size: number): { bytes: Uint8Array; rest: boolean } {
  const bytes = new Uint8Array(size);
  let n = 0;
  let high = -1;
  let at = 0;
  for (; at < data.length && n < size; at++) {
    const c = data[at] ?? 0;
    if (c === 0x20 || (c >= 0x09 && c <= 0x0d)) continue;
    const digit = hexDigit(c);
    if (digit < 0) throw invalid("Invalid hex data");
    if (high < 0) high = digit;
    else {
      bytes[n++] = (high << 4) | digit;
      high = -1;
    }
  }
  if (n < size) throw invalid("The data is truncated");
  const rest = data.subarray(at).some((c) => !(c === 0x20 || (c >= 0x09 && c <= 0x0d)));
  return { bytes, rest };
}

function hexDigit(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  return -1;
}

function skip(value: string | undefined, min: number): number {
  if (value === undefined) return 0;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min) throw invalid("Invalid line skip or byte skip");
  return n;
}
