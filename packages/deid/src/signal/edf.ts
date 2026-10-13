/**
 * EDF and BDF recordings (WP-91): the European Data Format (EDF, EDF+) and BioSemi's 24-bit
 * variant (BDF, BDF+), read for viewers and de-identified for upload, never converted.
 *
 * A file is a 256-byte header, 256 bytes per signal, then data records of a fixed duration, each
 * holding every signal's samples of that duration in turn (16-bit little-endian integers, 24-bit
 * for BDF). Physical values are the digital ones scaled from the digital range to the physical
 * one. EDF+ and BDF+ add annotation signals (`EDF Annotations`) of text annotations with times.
 */
import type { SignalChannel } from "@yggdrasil/specs";
import { ascii, latin1 } from "../bytes.ts";
import type { FieldChange } from "../file.ts";
import { channelList, invalidSignal, type SignalWindow, UnsupportedSignal } from "./common.ts";

export interface EdfSignal {
  readonly label: string;
  readonly transducer: string;
  readonly unit: string;
  readonly physicalMin: number;
  readonly physicalMax: number;
  readonly digitalMin: number;
  readonly digitalMax: number;
  readonly prefiltering: string;
  readonly samplesPerRecord: number;
  /** An EDF+ or BDF+ annotation signal (`EDF Annotations`, `BDF Annotations`). */
  readonly annotation: boolean;
  /** Byte offset of the signal's samples in a data record. */
  readonly offset: number;
}

export interface EdfHeader {
  readonly kind: "edf" | "bdf";
  /** EDF+ or BDF+ continuous (`C`), or plain EDF or BDF (empty). Discontinuous files are refused. */
  readonly plus: "" | "C";
  readonly headerBytes: number;
  /** Data records: the header's count, or (when it says -1) as many as the file holds. */
  readonly records: number;
  /** Seconds a data record lasts. */
  readonly recordDuration: number;
  readonly signals: readonly EdfSignal[];
  readonly recordBytes: number;
  readonly bytesPerSample: 2 | 3;
}

const BDF_MAGIC = [0xff, 0x42, 0x49, 0x4f, 0x53, 0x45, 0x4d, 0x49]; // 0xFF "BIOSEMI"

/** An EDF file's first 8 bytes (`0` and seven spaces), or BDF's (0xFF `BIOSEMI`). */
export function edfKind(head: Uint8Array): "edf" | "bdf" | undefined {
  if (head.length < 8) return undefined;
  if (latin1(head.subarray(0, 8)) === "0       ") return "edf";
  return BDF_MAGIC.every((byte, i) => head[i] === byte) ? "bdf" : undefined;
}

/** The header's length from its first 256 bytes, to read the rest. */
export function edfHeaderBytes(head: Uint8Array): number {
  if (head.length < 256 || !edfKind(head)) throw invalidSignal("Not an EDF or BDF file");
  const count = integer(field(head, 252, 4), "number of signals");
  if (count < 1 || count > 4096) throw invalidSignal("The EDF header has no signals");
  return 256 * (count + 1);
}

const field = (bytes: Uint8Array, at: number, length: number) =>
  latin1(bytes.subarray(at, at + length)).trim();

function integer(text: string, name: string): number {
  if (!/^[+-]?[0-9]+$/.test(text)) throw invalidSignal(`The EDF header's ${name} is not a number`);
  return Number.parseInt(text, 10);
}

function decimal(text: string, name: string): number {
  const value = Number(text.replace(",", "."));
  if (text === "" || !Number.isFinite(value)) {
    throw invalidSignal(`The EDF header's ${name} is not a number`);
  }
  return value;
}

/**
 * Reads an EDF or BDF header: `bytes` holds at least the whole header, and `size` is the file's
 * length (the data records it holds, when the header leaves their count open).
 */
export function readEdfHeader(bytes: Uint8Array, size = bytes.length): EdfHeader {
  const kind = edfKind(bytes);
  if (!kind) throw invalidSignal("Not an EDF or BDF file");
  const headerBytes = edfHeaderBytes(bytes);
  if (bytes.length < headerBytes) throw invalidSignal("The EDF header is cut short");
  const count = headerBytes / 256 - 1;
  if (integer(field(bytes, 184, 8), "header size") !== headerBytes) {
    throw invalidSignal("The EDF header's size does not match its number of signals");
  }
  const reserved = field(bytes, 192, 44);
  if (/^(?:EDF|BDF)\+D/.test(reserved)) {
    throw new UnsupportedSignal("Discontinuous EDF+ and BDF+ files (EDF+D) are not read");
  }
  const plus = /^(?:EDF|BDF)\+C/.test(reserved) ? "C" : "";
  const recordDuration = decimal(field(bytes, 244, 8), "record duration");
  if (!(recordDuration > 0)) {
    throw new UnsupportedSignal(
      "EDF files without a record duration (annotations only) are not read",
    );
  }
  const bytesPerSample = kind === "bdf" ? 3 : 2;
  const columns = (width: number, index: number, base: number) =>
    field(bytes, 256 + base * count + index * width, width);
  // The per-signal fields: label 16, transducer 80, unit 8, physical min 8 and max 8, digital
  // min 8 and max 8, prefiltering 80, samples per record 8, reserved 32 (each block of all signals).
  const signals: EdfSignal[] = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const label = columns(16, i, 0);
    const samplesPerRecord = integer(columns(8, i, 216), "samples per record");
    if (samplesPerRecord < 1) throw invalidSignal("An EDF signal has no samples");
    const signal: EdfSignal = {
      label,
      transducer: columns(80, i, 16),
      unit: columns(8, i, 96),
      physicalMin: decimal(columns(8, i, 104), "physical minimum"),
      physicalMax: decimal(columns(8, i, 112), "physical maximum"),
      digitalMin: integer(columns(8, i, 120), "digital minimum"),
      digitalMax: integer(columns(8, i, 128), "digital maximum"),
      prefiltering: columns(80, i, 136),
      samplesPerRecord,
      annotation: plus === "C" && /^(?:EDF|BDF) Annotations$/.test(label),
      offset,
    };
    if (!signal.annotation) {
      if (signal.digitalMax <= signal.digitalMin) {
        throw invalidSignal("An EDF signal's digital range is empty");
      }
      if (signal.physicalMax === signal.physicalMin) {
        throw invalidSignal("An EDF signal's physical range is empty");
      }
    }
    signals.push(signal);
    offset += samplesPerRecord * bytesPerSample;
  }
  if (signals.every((signal) => signal.annotation)) {
    throw new UnsupportedSignal("The EDF file holds annotations only");
  }
  const recordBytes = offset;
  const held = Math.floor((size - headerBytes) / recordBytes);
  let records = integer(field(bytes, 236, 8), "number of data records");
  if (records === -1) records = held;
  if (records < 1) throw invalidSignal("The EDF file has no data records");
  if (records > held) throw invalidSignal("The EDF file is shorter than its header says");
  return {
    kind,
    plus,
    headerBytes,
    records,
    recordDuration,
    signals,
    recordBytes,
    bytesPerSample,
  };
}

/** Printable ASCII for metadata: µ as u, anything else outside it as `?`. */
export const printable = (text: string) =>
  text
    .replace(/µ/g, "u")
    .replace(/[^\x20-\x7e]/g, "?")
    .slice(0, 64);

/** The recording's channels (annotation signals left out), as asset metadata lists them. */
export function edfChannels(header: EdfHeader): [SignalChannel, ...SignalChannel[]] {
  return channelList(
    header.signals
      .filter((signal) => !signal.annotation)
      .map((signal) => ({
        label: printable(signal.label),
        unit: printable(signal.unit).slice(0, 32),
        rate: signal.samplesPerRecord / header.recordDuration,
        samples: signal.samplesPerRecord * header.records,
      })),
  );
}

/** The signals viewers show: every one but the annotation signals. */
export const edfDataSignals = (header: EdfHeader) =>
  header.signals.filter((signal) => !signal.annotation);

/**
 * The data records `[first, last)` covering seconds `[start, end)`, clamped to the recording.
 */
export function edfRecords(header: EdfHeader, start: number, end: number): [number, number] {
  const first = Math.max(0, Math.min(header.records, Math.floor(start / header.recordDuration)));
  const last = Math.max(first, Math.min(header.records, Math.ceil(end / header.recordDuration)));
  return [first, last];
}

/**
 * Samples of `channels` (indexes among {@link edfDataSignals}) from data records `first` on, read
 * from `bytes` (those records, back to back), as physical values.
 */
export function edfSamples(
  header: EdfHeader,
  bytes: Uint8Array,
  first: number,
  channels: readonly number[],
): SignalWindow[] {
  const signals = edfDataSignals(header);
  const records = Math.floor(bytes.length / header.recordBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return channels.map((channel) => {
    const signal = signals[channel];
    if (!signal) throw new RangeError(`No channel ${channel}`);
    const n = signal.samplesPerRecord;
    const values = new Float32Array(n * records);
    const scale =
      (signal.physicalMax - signal.physicalMin) / (signal.digitalMax - signal.digitalMin);
    for (let r = 0; r < records; r++) {
      let at = r * header.recordBytes + signal.offset;
      for (let i = 0; i < n; i++) {
        let digital: number;
        if (header.bytesPerSample === 2) {
          digital = view.getInt16(at, true);
          at += 2;
        } else {
          const raw =
            view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16);
          digital = (raw << 8) >> 8;
          at += 3;
        }
        values[r * n + i] = (digital - signal.digitalMin) * scale + signal.physicalMin;
      }
    }
    return { start: first * header.recordDuration, rate: n / header.recordDuration, values };
  });
}

const pad = (text: string, width: number) => text.padEnd(width, " ").slice(0, width);

/** The anonymous identification fields EDF+ defines (`X` for each unknown subfield). */
const PATIENT = "X X X X";
const RECORDING = "Startdate X X X X";
/** EDF+'s start date when the real one is not given (1 January 1985), and midnight. */
const START_DATE = "01.01.85";
const START_TIME = "00.00.00";

/**
 * De-identifies an EDF or BDF file in place of a copy, moving no byte: the patient and recording
 * identification become EDF+'s anonymous `X` fields, the start date and time 01.01.85 00.00.00,
 * each signal's reserved field is blanked, and every text annotation of EDF+ annotation signals
 * is zeroed (only each record's time-keeping annotation stays). Bytes after the last data record
 * go; a count of -1 data records becomes the count the file holds.
 */
export function deidentifyEdf(bytes: Uint8Array): { bytes: Uint8Array; changes: FieldChange[] } {
  const header = readEdfHeader(bytes);
  const end = header.headerBytes + header.records * header.recordBytes;
  const out = bytes.slice(0, end);
  const changes: FieldChange[] = [];
  const write = (at: number, width: number, value: string, name: string) => {
    const next = pad(value, width);
    if (latin1(out.subarray(at, at + width)) === next) return;
    out.set(ascii(next), at);
    changes.push({ field: name, action: "D" });
  };
  write(8, 80, PATIENT, "patient identification");
  write(88, 80, RECORDING, "recording identification");
  write(168, 8, START_DATE, "start date");
  write(176, 8, START_TIME, "start time");
  // Not a de-identification change: the count the file holds, where the header left it open.
  out.set(ascii(pad(String(header.records), 8)), 236);
  const count = header.signals.length;
  let reserved = false;
  for (let i = 0; i < count; i++) {
    const at = 256 + 224 * count + i * 32;
    if (out.subarray(at, at + 32).some((byte) => byte !== 0x20)) reserved = true;
    out.fill(0x20, at, at + 32);
  }
  if (reserved) changes.push({ field: "signal reserved field", action: "Z" });
  let annotations = false;
  for (const signal of header.signals) {
    if (!signal.annotation) continue;
    const length = signal.samplesPerRecord * header.bytesPerSample;
    for (let r = 0; r < header.records; r++) {
      const at = header.headerBytes + r * header.recordBytes + signal.offset;
      const kept = timekeeping(out.subarray(at, at + length));
      if (out.subarray(at + kept, at + length).some((byte) => byte !== 0)) annotations = true;
      out.fill(0, at + kept, at + length);
    }
  }
  if (annotations) changes.push({ field: "annotations", action: "X" });
  if (end < bytes.length) changes.push({ field: "trailing data", action: "X" });
  return { bytes: out, changes };
}

/**
 * How many bytes of a record's annotation signal its time-keeping annotation takes, rewritten in
 * place as `+onset 0x14 0x14 0x00` (an empty annotation; text after the onset is dropped). Zero
 * when the record does not start with one.
 */
function timekeeping(bytes: Uint8Array): number {
  // The onset (`+` or `-`, digits, an optional fraction), then two 0x14 bytes.
  const match = /^[+-][0-9]+(?:\.[0-9]+)?/.exec(latin1(bytes.subarray(0, 40)));
  if (!match) return 0;
  const length = match[0].length + 2;
  if (bytes[length - 2] !== 0x14 || bytes[length - 1] !== 0x14) return 0;
  if (length >= bytes.length) return 0;
  bytes[length] = 0;
  return length + 1;
}
