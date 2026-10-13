/**
 * DICOM waveforms (WP-91): 12-lead and general ECG, ambulatory ECG, hemodynamic and routine EEG
 * instances, read without a DICOM library (the ingest worker and the viewer both use it).
 *
 * The samples lie in the Waveform Sequence (5400,0100): one item per multiplex group, each with
 * its channels (Channel Definition Sequence), sampling frequency, number of samples, and its
 * Waveform Data (5400,1010), interleaved sample by sample. Physical values are `(raw + baseline)
 * × sensitivity × correction factor`, in the sensitivity's units (PS3.3 C.10.9).
 */
import type { SignalChannel } from "@yggdrasil/specs";
import { latin1 } from "../bytes.ts";
import { channelList, invalidSignal, type SignalWindow, UnsupportedSignal } from "./common.ts";
import { printable } from "./edf.ts";

export interface WaveformChannel {
  readonly label: string;
  readonly unit: string;
  readonly sensitivity: number;
  readonly correction: number;
  readonly baseline: number;
}

export interface WaveformGroup {
  readonly label: string;
  readonly original: boolean;
  readonly rate: number;
  readonly samples: number;
  readonly bitsAllocated: 8 | 16 | 32;
  readonly interpretation: "SB" | "UB" | "SS" | "US" | "SL" | "UL";
  readonly channels: readonly WaveformChannel[];
  /** Where Waveform Data lies in the file, and its length. */
  readonly data: { readonly offset: number; readonly length: number };
}

const IMPLICIT = "1.2.840.10008.1.2";
const EXPLICIT = "1.2.840.10008.1.2.1";

/** Elements read as sequences in implicit VR files, where nothing else says so. */
const SEQUENCES = new Set([0x5400_0100, 0x003a_0200, 0x003a_0208, 0x003a_0211]);
const LONG_VRS = new Set(["OB", "OD", "OF", "OL", "OV", "OW", "SQ", "UC", "UN", "UR", "UT"]);

interface Element {
  readonly tag: number;
  readonly offset: number;
  readonly length: number;
  readonly items?: readonly (readonly Element[])[];
}

class Reader {
  private readonly view: DataView;
  constructor(
    private readonly bytes: Uint8Array,
    private readonly explicit: boolean,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** Elements from `at` to `end` (or to an item delimiter when `end` is undefined). */
  elements(at: number, end: number | undefined): { list: Element[]; next: number } {
    const list: Element[] = [];
    const limit = end ?? this.bytes.length;
    while (at + 8 <= limit) {
      const group = this.view.getUint16(at, true);
      const number = this.view.getUint16(at + 2, true);
      const tag = group * 0x10000 + number;
      if (tag === 0xfffe_e00d) return { list, next: at + 8 }; // Item delimiter.
      let vr = "";
      let length: number;
      let value: number;
      if (!this.explicit || group === 0xfffe) {
        length = this.view.getUint32(at + 4, true);
        value = at + 8;
      } else {
        vr = String.fromCharCode(this.bytes[at + 4] ?? 0, this.bytes[at + 5] ?? 0);
        if (!/^[A-Z]{2}$/.test(vr)) throw invalidSignal("The DICOM file is not explicit VR");
        if (LONG_VRS.has(vr)) {
          length = this.view.getUint32(at + 8, true);
          value = at + 12;
        } else {
          length = this.view.getUint16(at + 6, true);
          value = at + 8;
        }
      }
      const sequence = vr === "SQ" || (!this.explicit && SEQUENCES.has(tag));
      if (sequence || length === 0xffff_ffff) {
        const { items, next } = this.items(
          value,
          length === 0xffff_ffff ? undefined : value + length,
        );
        list.push({ tag, offset: value, length: next - value, items });
        at = next;
        continue;
      }
      if (value + length > this.bytes.length) throw invalidSignal("The DICOM file is cut short");
      list.push({ tag, offset: value, length });
      at = value + length;
    }
    return { list, next: at };
  }

  /** A sequence's items, up to `end` or its delimiter. */
  private items(at: number, end: number | undefined) {
    const items: Element[][] = [];
    const limit = end ?? this.bytes.length;
    while (at + 8 <= limit) {
      const tag = this.view.getUint16(at, true) * 0x10000 + this.view.getUint16(at + 2, true);
      const length = this.view.getUint32(at + 4, true);
      if (tag === 0xfffe_e0dd) return { items, next: at + 8 };
      if (tag !== 0xfffe_e000) throw invalidSignal("A DICOM sequence holds something not an item");
      const inner = this.elements(at + 8, length === 0xffff_ffff ? undefined : at + 8 + length);
      items.push(inner.list);
      at = length === 0xffff_ffff ? inner.next : at + 8 + length;
    }
    return { items, next: end ?? at };
  }

  text(element: Element | undefined): string {
    if (!element) return "";
    return latin1(this.bytes.subarray(element.offset, element.offset + element.length))
      .replace(/[\0 ]+$/, "")
      .trim();
  }

  uint(element: Element | undefined): number | undefined {
    if (!element) return undefined;
    if (element.length === 2) return this.view.getUint16(element.offset, true);
    if (element.length === 4) return this.view.getUint32(element.offset, true);
    return undefined;
  }

  decimal(element: Element | undefined): number | undefined {
    const text = this.text(element).split("\\")[0] ?? "";
    const value = Number(text);
    return text !== "" && Number.isFinite(value) ? value : undefined;
  }
}

const find = (list: readonly Element[] | undefined, tag: number) =>
  list?.find((element) => element.tag === tag);

/** The transfer syntax of a Part 10 file and where its data set starts. */
function dataSet(bytes: Uint8Array): { explicit: boolean; start: number } {
  if (bytes.length < 132 || latin1(bytes.subarray(128, 132)) !== "DICM") {
    throw invalidSignal("Not a DICOM Part 10 file");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 132;
  let syntax = "";
  // File meta information: explicit VR little endian, group 0002.
  while (at + 8 <= bytes.length && view.getUint16(at, true) === 0x0002) {
    const vr = latin1(bytes.subarray(at + 4, at + 6));
    const long = LONG_VRS.has(vr);
    const length = long ? view.getUint32(at + 8, true) : view.getUint16(at + 6, true);
    const value = at + (long ? 12 : 8);
    if (view.getUint16(at + 2, true) === 0x0010) {
      syntax = latin1(bytes.subarray(value, value + length)).replace(/[\0 ]+$/, "");
    }
    at = value + length;
  }
  if (syntax !== IMPLICIT && syntax !== EXPLICIT) {
    throw new UnsupportedSignal(`DICOM waveforms in transfer syntax ${syntax || "?"} are not read`);
  }
  return { explicit: syntax === EXPLICIT, start: at };
}

const INTERPRETATIONS = new Set(["SB", "UB", "SS", "US", "SL", "UL"]);

/** Reads a DICOM waveform's multiplex groups. Files without a Waveform Sequence are refused. */
export function readWaveform(bytes: Uint8Array): WaveformGroup[] {
  const { explicit, start } = dataSet(bytes);
  const reader = new Reader(bytes, explicit);
  const { list } = reader.elements(start, bytes.length);
  const sequence = find(list, 0x5400_0100);
  if (!sequence?.items?.length) throw invalidSignal("The DICOM file has no waveform");
  return sequence.items.map((item): WaveformGroup => {
    const count = reader.uint(find(item, 0x003a_0005)) ?? 0;
    const samples = reader.uint(find(item, 0x003a_0010)) ?? 0;
    const rate = reader.decimal(find(item, 0x003a_001a)) ?? 0;
    const bits = reader.uint(find(item, 0x5400_1004));
    const interpretation = reader.text(find(item, 0x5400_1006));
    const data = find(item, 0x5400_1010);
    if (count < 1 || samples < 1 || !(rate > 0) || !data) {
      throw invalidSignal("A DICOM waveform group lacks its channels, samples, rate or data");
    }
    if (!INTERPRETATIONS.has(interpretation) || (bits !== 8 && bits !== 16 && bits !== 32)) {
      throw new UnsupportedSignal(
        `DICOM waveform samples of ${bits ?? "?"} bits as ${interpretation || "?"} are not read`,
      );
    }
    if (data.length < count * samples * (bits / 8)) {
      throw invalidSignal("A DICOM waveform's data is shorter than its samples");
    }
    const definitions = find(item, 0x003a_0200)?.items ?? [];
    if (definitions.length !== count) {
      throw invalidSignal("A DICOM waveform group does not define each channel");
    }
    const channels = definitions.map((definition): WaveformChannel => {
      const source = find(definition, 0x003a_0208)?.items?.[0];
      const units = find(definition, 0x003a_0211)?.items?.[0];
      const sensitivity = reader.decimal(find(definition, 0x003a_0210));
      return {
        // Channel Label is removed by de-identification (basic profile); the source's meaning stays.
        label:
          reader.text(find(definition, 0x003a_0203)) ||
          reader.text(find(source, 0x0008_0104)) ||
          reader.text(find(source, 0x0008_0100)),
        unit: sensitivity === undefined ? "" : reader.text(find(units, 0x0008_0100)),
        sensitivity: sensitivity ?? 1,
        correction: reader.decimal(find(definition, 0x003a_0212)) ?? 1,
        baseline: reader.decimal(find(definition, 0x003a_0213)) ?? 0,
      };
    });
    return {
      label: reader.text(find(item, 0x003a_0020)),
      original: reader.text(find(item, 0x003a_0004)).toUpperCase() === "ORIGINAL",
      rate,
      samples,
      bitsAllocated: bits,
      interpretation: interpretation as WaveformGroup["interpretation"],
      channels,
      data: { offset: data.offset, length: data.length },
    };
  });
}

/** The group viewers show: the first original one, else the first. */
export function shownGroup(groups: readonly WaveformGroup[]): WaveformGroup {
  const group = groups.find((item) => item.original) ?? groups[0];
  if (!group) throw invalidSignal("The DICOM file has no waveform");
  return group;
}

export function waveformChannels(group: WaveformGroup): [SignalChannel, ...SignalChannel[]] {
  return channelList(
    group.channels.map((channel) => ({
      label: printable(channel.label),
      unit: printable(channel.unit).slice(0, 32),
      rate: group.rate,
      samples: group.samples,
    })),
  );
}

/** Every channel's samples of a group, from its Waveform Data (`data`), as physical values. */
export function waveformSamples(group: WaveformGroup, data: Uint8Array): SignalWindow[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = group.channels.length;
  const size = group.bitsAllocated / 8;
  return group.channels.map((channel, c) => {
    const values = new Float32Array(group.samples);
    const scale = channel.sensitivity * channel.correction;
    for (let i = 0; i < group.samples; i++) {
      const at = (i * count + c) * size;
      let raw: number;
      switch (group.interpretation) {
        case "SB":
          raw = view.getInt8(at);
          break;
        case "UB":
          raw = view.getUint8(at);
          break;
        case "SS":
          raw = view.getInt16(at, true);
          break;
        case "US":
          raw = view.getUint16(at, true);
          break;
        case "SL":
          raw = view.getInt32(at, true);
          break;
        case "UL":
          raw = view.getUint32(at, true);
          break;
      }
      values[i] = (raw + channel.baseline) * scale;
    }
    return { start: 0, rate: group.rate, values };
  });
}
