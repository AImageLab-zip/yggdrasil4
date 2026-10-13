/**
 * PhysioNet WFDB records (WP-91): a text header (`.hea`) naming one or more signal files (`.dat`)
 * and their sample formats, read for viewers and de-identified for upload, never converted.
 *
 * The header's first line is the record line (`name nsig [fs[/cfreq[(base)]] [nsamp [time
 * [date]]]]`), then one line per signal (`file format[xspf][:skew][+offset] [gain[(baseline)]
 * [/units]] [adcres] [adczero] [initval] [checksum] [blocksize] [description]`); `#` lines are
 * comments (where PhysioNet records keep age, sex, diagnoses and medications). Signals of one
 * file are interleaved frame by frame, each with `spf` samples a frame.
 */
import type { SignalChannel } from "@yggdrasil/specs";
import { ascii, latin1 } from "../bytes.ts";
import type { FieldChange } from "../file.ts";
import { channelList, invalidSignal, type SignalWindow, UnsupportedSignal } from "./common.ts";
import { printable } from "./edf.ts";

/** The formats read: samples in a group of `bytes` bytes. */
const FORMATS: Readonly<Record<number, { readonly samples: number; readonly bytes: number }>> = {
  16: { samples: 1, bytes: 2 },
  61: { samples: 1, bytes: 2 },
  80: { samples: 1, bytes: 1 },
  160: { samples: 1, bytes: 2 },
  212: { samples: 2, bytes: 3 },
  24: { samples: 1, bytes: 3 },
  32: { samples: 1, bytes: 4 },
};

/** The sample value WFDB writes for a missing sample, by format. */
const INVALID: Readonly<Record<number, number>> = {
  16: -32768,
  61: -32768,
  80: -128,
  160: -32768,
  212: -2048,
  24: -8388608,
  32: -2147483648,
};

export interface WfdbSignal {
  readonly file: string;
  readonly format: number;
  /** Samples a frame. */
  readonly spf: number;
  /** Bytes before the first sample in the file. */
  readonly offset: number;
  /** Digital units per physical unit. */
  readonly gain: number;
  readonly baseline: number;
  readonly units: string;
  readonly description: string;
  /** The line's fields, the file name first and the description last when there is one. */
  readonly fields: readonly string[];
}

export interface WfdbHeader {
  readonly record: string;
  /** Frames a second. */
  readonly frequency: number;
  /** The record line's frequency field as written (`360`, `250/1000(0)`), or absent. */
  readonly frequencyField?: string;
  /** Frames, when the header gives them. */
  readonly frames?: number;
  readonly signals: readonly WfdbSignal[];
}

const NUMBER = /^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

function number(text: string, name: string): number {
  if (!NUMBER.test(text)) throw invalidSignal(`The WFDB header's ${name} is not a number`);
  return Number(text);
}

/** Header lines that are not comments or blank. */
function lines(text: string): string[] {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** Reads a WFDB header. Multi-segment records and the formats not in {@link FORMATS} are refused. */
export function readWfdbHeader(bytes: Uint8Array): WfdbHeader {
  if (bytes.length > 1024 * 1024) throw invalidSignal("The WFDB header is too large");
  const [recordLine, ...signalLines] = lines(latin1(bytes));
  if (!recordLine) throw invalidSignal("The WFDB header is empty");
  const [name = "", count = "", frequencyField, framesField] = recordLine.split(/\s+/);
  if (name.includes("/")) {
    throw new UnsupportedSignal("Multi-segment WFDB records are not read");
  }
  if (!/^[0-9]+$/.test(count)) throw invalidSignal("The WFDB record line has no signal count");
  const signalCount = Number.parseInt(count, 10);
  if (signalCount < 1) throw new UnsupportedSignal("The WFDB record has no signals");
  let frequency = 250;
  if (frequencyField !== undefined) {
    const match = /^([^/(]+)(?:\/([^(]+)(?:\(([^)]*)\))?)?$/.exec(frequencyField);
    if (!match) throw invalidSignal("The WFDB record line's frequency is not a number");
    frequency = number(match[1] ?? "", "frequency");
    if (match[2] !== undefined) number(match[2], "counter frequency");
    if (match[3] !== undefined) number(match[3], "base counter value");
    if (!(frequency > 0)) throw invalidSignal("The WFDB record's frequency is not positive");
  }
  let frames: number | undefined;
  if (framesField !== undefined) {
    if (!/^[0-9]+$/.test(framesField))
      throw invalidSignal("The WFDB record's length is not a number");
    frames = Number.parseInt(framesField, 10) || undefined;
  }
  if (signalLines.length < signalCount)
    throw invalidSignal("The WFDB header lists too few signals");
  const signals = signalLines.slice(0, signalCount).map((line): WfdbSignal => {
    const tokens = line.split(/\s+/);
    const [file = "", formatField = "", gainField, , adcZero] = tokens;
    if (file === "-" || file === "")
      throw new UnsupportedSignal("WFDB signals read from standard input are not read");
    if (/[/\\]/.test(file)) throw invalidSignal("A WFDB signal file is named with a folder");
    const format = /^([0-9]+)(?:x([0-9]+))?(?::([+-]?[0-9]+))?(?:\+([0-9]+))?$/.exec(formatField);
    if (!format) throw invalidSignal("A WFDB signal's format is not a number");
    const code = Number.parseInt(format[1] ?? "", 10);
    if (!FORMATS[code]) {
      throw new UnsupportedSignal(
        `WFDB format ${code} is not read (16, 61, 80, 160, 212, 24, 32 are)`,
      );
    }
    if (format[3] !== undefined && Number.parseInt(format[3], 10) !== 0) {
      throw new UnsupportedSignal("WFDB signals with a skew are not read");
    }
    const spf = format[2] === undefined ? 1 : Number.parseInt(format[2], 10);
    if (spf < 1) throw invalidSignal("A WFDB signal has no samples a frame");
    const zero = adcZero === undefined ? 0 : number(adcZero, "ADC zero");
    let gain = 200;
    let baseline = zero;
    let units = "mV";
    if (gainField !== undefined) {
      const match = /^([^(/]+)(?:\(([^)]*)\))?(?:\/(.*))?$/.exec(gainField);
      if (!match) throw invalidSignal("A WFDB signal's gain is not a number");
      gain = number(match[1] ?? "", "gain") || 200;
      if (match[2] !== undefined) baseline = number(match[2], "baseline");
      if (match[3] !== undefined) units = match[3];
    }
    return {
      file,
      format: code,
      spf,
      offset: format[4] === undefined ? 0 : Number.parseInt(format[4], 10),
      gain,
      baseline,
      units,
      description: tokens.length > 8 ? tokens.slice(8).join(" ") : "",
      fields: tokens.length > 8 ? [...tokens.slice(0, 8), tokens.slice(8).join(" ")] : tokens,
    };
  });
  for (const signal of signals) {
    const first = signals.find((other) => other.file === signal.file);
    if (first && (first.format !== signal.format || first.offset !== signal.offset)) {
      throw invalidSignal("The signals of a WFDB file differ in format");
    }
  }
  return {
    record: name,
    frequency,
    ...(frequencyField !== undefined && { frequencyField }),
    ...(frames !== undefined && { frames }),
    signals,
  };
}

/** The signal files a header names, in order of first appearance. */
export function wfdbFiles(header: WfdbHeader): string[] {
  return [...new Set(header.signals.map((signal) => signal.file))];
}

/** The signals stored in `file`, in header order, with their index among all signals. */
function signalsOf(header: WfdbHeader, file: string) {
  return header.signals
    .map((signal, index) => ({ signal, index }))
    .filter(({ signal }) => signal.file === file);
}

/** How a file's frames lie: samples a frame and the format's groups. */
function layoutOf(header: WfdbHeader, file: string) {
  const signals = signalsOf(header, file);
  const first = signals[0]?.signal;
  if (!first) throw new RangeError(`No signal in ${file}`);
  const group = FORMATS[first.format] ?? { samples: 1, bytes: 2 };
  return {
    signals,
    format: first.format,
    offset: first.offset,
    frame: signals.reduce((sum, { signal }) => sum + signal.spf, 0),
    group,
  };
}

/** Frames a signal file of `size` bytes holds. */
export function wfdbFramesIn(header: WfdbHeader, file: string, size: number): number {
  const { offset, frame, group } = layoutOf(header, file);
  const samples = Math.floor(Math.max(0, size - offset) / group.bytes) * group.samples;
  return Math.floor(samples / frame);
}

/**
 * The record's frames: the header's count, else (or when the files hold fewer) what the signal
 * files hold, `sizes` giving each file's length by name.
 */
export function wfdbFrames(header: WfdbHeader, sizes: ReadonlyMap<string, number>): number {
  let held = Number.POSITIVE_INFINITY;
  for (const file of wfdbFiles(header)) {
    const size = sizes.get(file);
    if (size === undefined) throw invalidSignal(`The WFDB signal file ${file} is missing`);
    held = Math.min(held, wfdbFramesIn(header, file, size));
  }
  const frames = Math.min(header.frames ?? held, held);
  if (!(frames >= 1)) throw invalidSignal("The WFDB record holds no samples");
  return frames;
}

export function wfdbChannels(
  header: WfdbHeader,
  frames: number,
): [SignalChannel, ...SignalChannel[]] {
  return channelList(
    header.signals.map((signal) => ({
      label: printable(signal.description),
      unit: printable(signal.units).slice(0, 32),
      rate: header.frequency * signal.spf,
      samples: frames * signal.spf,
    })),
  );
}

/** The byte range of `file` holding frames `[first, last)`, and where in it frame `first` starts. */
export function wfdbRange(
  header: WfdbHeader,
  file: string,
  first: number,
  last: number,
): { start: number; end: number; skip: number } {
  const { offset, frame, group } = layoutOf(header, file);
  const from = first * frame;
  const to = last * frame;
  const groupFrom = Math.floor(from / group.samples);
  const groupTo = Math.ceil(to / group.samples);
  return {
    start: offset + groupFrom * group.bytes,
    end: offset + groupTo * group.bytes,
    skip: from - groupFrom * group.samples,
  };
}

/** Raw samples of a byte run in a format, in file order (`INVALID` kept as is). */
function decode(format: number, bytes: Uint8Array): Int32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const group = FORMATS[format] ?? { samples: 1, bytes: 2 };
  const groups = Math.floor(bytes.length / group.bytes);
  const out = new Int32Array(groups * group.samples);
  for (let g = 0, at = 0; g < groups; g++, at += group.bytes) {
    switch (format) {
      case 16:
        out[g] = view.getInt16(at, true);
        break;
      case 61:
        out[g] = view.getInt16(at, false);
        break;
      case 80:
        out[g] = view.getUint8(at) - 128;
        break;
      case 160:
        out[g] = view.getUint16(at, true) - 32768;
        break;
      case 24:
        out[g] =
          ((view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16)) <<
            8) >>
          8;
        break;
      case 32:
        out[g] = view.getInt32(at, true);
        break;
      case 212: {
        const b0 = view.getUint8(at);
        const b1 = view.getUint8(at + 1);
        const b2 = view.getUint8(at + 2);
        out[2 * g] = ((b0 | ((b1 & 0x0f) << 8)) << 20) >> 20;
        out[2 * g + 1] = ((b2 | ((b1 & 0xf0) << 4)) << 20) >> 20;
        break;
      }
    }
  }
  return out;
}

/**
 * Samples of the signals stored in `file` from frame `first` on, decoded from `bytes` (the range
 * {@link wfdbRange} gave, with its `skip`), as physical values by signal index.
 */
export function wfdbSamples(
  header: WfdbHeader,
  file: string,
  bytes: Uint8Array,
  first: number,
  skip: number,
): Map<number, SignalWindow> {
  const { signals, format, frame } = layoutOf(header, file);
  const raw = decode(format, bytes).subarray(skip);
  const frames = Math.floor(raw.length / frame);
  const invalid = INVALID[format];
  const out = new Map<number, SignalWindow>();
  let within = 0;
  for (const { signal, index } of signals) {
    const values = new Float32Array(frames * signal.spf);
    for (let f = 0; f < frames; f++) {
      for (let s = 0; s < signal.spf; s++) {
        const value = raw[f * frame + within + s] ?? 0;
        values[f * signal.spf + s] =
          value === invalid ? Number.NaN : (value - signal.baseline) / signal.gain;
      }
    }
    out.set(index, {
      start: first / header.frequency,
      rate: header.frequency * signal.spf,
      values,
    });
    within += signal.spf;
  }
  return out;
}

/** The de-identified record's name, and its signal files' names in order of first appearance. */
export const WFDB_RECORD = "record";
export const wfdbFileName = (index: number) =>
  index === 0 ? `${WFDB_RECORD}.dat` : `${WFDB_RECORD}_${index}.dat`;

/**
 * De-identifies a WFDB header: the record is renamed `record` and its signal files `record.dat`,
 * `record_1.dat`, … (original names often hold a patient's name or ID); the base time and date go,
 * and so do comments and info strings (`#` lines: age, sex, diagnoses, medications). The record
 * line states the record's length (`frames`). Signal lines keep their format, gain, baseline,
 * units, ADC fields and description, whose text must be printable ASCII.
 */
export function deidentifyWfdbHeader(
  bytes: Uint8Array,
  frames: number,
): { bytes: Uint8Array; changes: FieldChange[]; names: Map<string, string> } {
  const header = readWfdbHeader(bytes);
  const changes: FieldChange[] = [];
  const text = latin1(bytes);
  if (header.record !== WFDB_RECORD) changes.push({ field: "record name", action: "D" });
  const recordTokens = (lines(text)[0] ?? "").split(/\s+/);
  if (recordTokens.length > 4) changes.push({ field: "base time and date", action: "X" });
  if (/^\s*#/m.test(text)) changes.push({ field: "comments", action: "X" });
  const names = new Map(wfdbFiles(header).map((file, index) => [file, wfdbFileName(index)]));
  if ([...names].some(([from, to]) => from !== to)) {
    changes.push({ field: "signal file names", action: "D" });
  }
  const out = [
    [
      WFDB_RECORD,
      String(header.signals.length),
      header.frequencyField ?? "250",
      String(frames),
    ].join(" "),
    ...header.signals.map((signal) =>
      [names.get(signal.file) ?? signal.file, ...signal.fields.slice(1)].join(" "),
    ),
  ];
  const value = `${out.join("\n")}\n`;
  if (/[^\n\x20-\x7e]/.test(value)) {
    throw invalidSignal("The WFDB header holds characters other than ASCII in its signal lines");
  }
  return { bytes: ascii(value), changes, names };
}

/**
 * De-identifies a WFDB signal file: its samples stay as they are; the bytes before them (a
 * format's prolog, `+offset`) are zeroed.
 */
export function deidentifyWfdbData(
  header: WfdbHeader,
  file: string,
  bytes: Uint8Array,
): { bytes: Uint8Array; changes: FieldChange[] } {
  const { offset } = layoutOf(header, file);
  const out = bytes.slice();
  const changes: FieldChange[] = [];
  if (offset > 0 && out.subarray(0, offset).some((byte) => byte !== 0)) {
    out.fill(0, 0, Math.min(offset, out.length));
    changes.push({ field: "prolog", action: "Z" });
  }
  return { bytes: out, changes };
}
