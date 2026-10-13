import {
  ECG,
  ECG_LEADS,
  EEG,
  ecgDicom,
  ecgValue,
  ecgWfdb,
  eegEdf,
} from "@yggdrasil/scripts/synthetic";
import { describe, expect, it } from "vitest";
import { type DeidSettings, deidentifyPart10 } from "../src/index.ts";
import {
  deidentifyEdf,
  deidentifyWfdbData,
  deidentifyWfdbHeader,
  edfChannels,
  edfKind,
  edfSamples,
  openSignal,
  readEdfHeader,
  readWaveform,
  readWfdbHeader,
  shownGroup,
  UnsupportedSignal,
  waveformChannels,
  waveformSamples,
  wfdbChannels,
  wfdbFrames,
  wfdbRange,
  wfdbSamples,
} from "../src/signal/index.ts";
import { uidKey } from "./helpers.ts";

const decode = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);
const text = (value: string) => new TextEncoder().encode(value);

/** A source over in-memory assets, as the viewer's host reads them. */
const reader =
  (files: Record<string, Uint8Array>) => async (id: string, start?: number, end?: number) =>
    (files[id] ?? new Uint8Array()).slice(start ?? 0, end);

describe("EDF", () => {
  const file = eegEdf("Rossi Maria", "Rossi Maria talking");

  it("reads the header, channels and samples", () => {
    expect(edfKind(file)).toBe("edf");
    const header = readEdfHeader(file);
    expect(header.plus).toBe("C");
    expect(header.records).toBe(EEG.records);
    expect(edfChannels(header)).toEqual([
      ...EEG.labels.map((label) => ({ label, unit: "uV", rate: 256, samples: 2560 })),
      { label: "ECG", unit: "mV", rate: 128, samples: 1280 },
    ]);
    const records = file.subarray(header.headerBytes + header.recordBytes);
    const [fp1, , , ecg] = edfSamples(header, records, 1, [0, 1, 2, 3]);
    expect(fp1?.start).toBe(1);
    expect(fp1?.values.length).toBe(256 * 9);
    // Sample 64 of second 1: sin(2π · 10 · 1.25) = 0 → 0 µV, within a quantum.
    expect(Math.abs(fp1?.values[64] ?? 9)).toBeLessThan(0.02);
    expect(
      Math.abs((fp1?.values[16] ?? 0) - 50 * Math.sin(2 * Math.PI * 10 * (1 + 16 / 256))),
    ).toBeLessThan(0.02);
    expect(ecg?.rate).toBe(128);
    expect(Math.abs((ecg?.values[32] ?? 0) - ecgValue(1.25))).toBeLessThan(0.001);
  });

  it("de-identifies without moving a sample", () => {
    const { bytes, changes } = deidentifyEdf(file);
    expect(bytes.length).toBe(file.length);
    const out = decode(bytes);
    for (const word of [
      "Rossi",
      "Maria",
      "1951",
      "Bianchi",
      "Nihon",
      "EEG-0042",
      "14.03.24",
      "talking",
    ]) {
      expect(out).not.toContain(word);
    }
    expect(out.slice(8, 15)).toBe("X X X X");
    expect(out.slice(88, 105)).toBe("Startdate X X X X");
    expect(out.slice(168, 184)).toBe("01.01.8500.00.00");
    expect(changes.map(({ field }) => field)).toEqual([
      "patient identification",
      "recording identification",
      "start date",
      "start time",
      "signal reserved field",
      "annotations",
    ]);
    const before = readEdfHeader(file);
    const after = readEdfHeader(bytes);
    expect(edfChannels(after)).toEqual(edfChannels(before));
    // The time-keeping annotations stay: "+2\x14\x14\0" in record 2.
    const annotation = after.signals[4];
    const at = after.headerBytes + 2 * after.recordBytes + (annotation?.offset ?? 0);
    expect(decode(bytes.subarray(at, at + 5))).toBe("+2\x14\x14\0");
    // Samples are untouched.
    expect(bytes.subarray(after.headerBytes, at)).toEqual(file.subarray(after.headerBytes, at));
    // Again: nothing more to change.
    expect(deidentifyEdf(bytes).changes).toEqual([]);
  });

  it("drops trailing bytes and fills in an open record count", () => {
    const open = file.slice();
    open.set(text("-1      "), 236);
    const longer = new Uint8Array(open.length + 7);
    longer.set(open);
    const { bytes, changes } = deidentifyEdf(longer);
    expect(bytes.length).toBe(file.length);
    expect(decode(bytes.subarray(236, 244)).trim()).toBe("10");
    expect(changes.at(-1)).toEqual({ field: "trailing data", action: "X" });
  });

  it("refuses discontinuous and truncated files", () => {
    const discontinuous = file.slice();
    discontinuous.set(text("EDF+D"), 192);
    expect(() => readEdfHeader(discontinuous)).toThrow(UnsupportedSignal);
    expect(() => readEdfHeader(file.subarray(0, file.length - 10))).toThrow(/shorter/);
    expect(() => readEdfHeader(text("not an EDF file"))).toThrow(
      expect.objectContaining({ code: "format" }),
    );
  });

  it("reads windows through a source by range", async () => {
    const { bytes } = deidentifyEdf(file);
    const source = await openSignal(
      [
        {
          id: "a",
          meta: {
            kind: "asset",
            format: "edf",
            mediaType: "application/octet-stream",
            signal: { container: "edf", duration: 10, channels: edfChannels(readEdfHeader(bytes)) },
          },
        },
      ],
      reader({ a: bytes }),
    );
    expect(source.duration).toBe(10);
    const windows = await source.read(2, 3);
    expect(windows).toHaveLength(4);
    expect(windows[0]?.start).toBe(0);
    expect(windows[0]?.values.length).toBe(2560);
  });
});

describe("WFDB", () => {
  const record = ecgWfdb({ record: "rossi_maria", comments: ["# 69 M Rossi Maria", "# Aldomet"] });

  it("reads the header and decodes format 212", () => {
    const header = readWfdbHeader(record.header);
    expect(header.frequency).toBe(360);
    expect(header.frames).toBe(3600);
    expect(
      header.signals.map((s) => [s.file, s.format, s.gain, s.baseline, s.units, s.description]),
    ).toEqual([
      ["rossi_maria.dat", 212, 200, 1024, "mV", "MLII"],
      ["rossi_maria.dat", 212, 200, 1024, "mV", "V5"],
    ]);
    const frames = wfdbFrames(header, new Map([["rossi_maria.dat", record.data.length]]));
    expect(frames).toBe(3600);
    expect(wfdbChannels(header, frames)).toEqual([
      { label: "MLII", unit: "mV", rate: 360, samples: 3600 },
      { label: "V5", unit: "mV", rate: 360, samples: 3600 },
    ]);
    // An odd start frame inside a 212 group pair still decodes from the right sample.
    for (const first of [0, 91, 1000]) {
      const range = wfdbRange(header, "rossi_maria.dat", first, first + 10);
      const windows = wfdbSamples(
        header,
        "rossi_maria.dat",
        record.data.subarray(range.start, range.end),
        first,
        range.skip,
      );
      const v5 = windows.get(1);
      expect(v5?.start).toBeCloseTo(first / 360);
      expect(v5?.values[3]).toBeCloseTo(Math.round(ecgValue((first + 3) / 360, 1) * 200) / 200, 5);
    }
  });

  it("decodes format 16", () => {
    const sixteen = ecgWfdb({ format: 16 });
    const header = readWfdbHeader(sixteen.header);
    const range = wfdbRange(header, "100.dat", 90, 100);
    const mlii = wfdbSamples(
      header,
      "100.dat",
      sixteen.data.subarray(range.start, range.end),
      90,
      range.skip,
    ).get(0);
    expect(mlii?.values[0]).toBeCloseTo(Math.round(ecgValue(90 / 360) * 200) / 200, 5);
  });

  it("de-identifies the header: names, times and comments go", () => {
    const { bytes, changes, names } = deidentifyWfdbHeader(record.header, 3600);
    expect(decode(bytes)).toBe(
      "record 2 360 3600\nrecord.dat 212 200 11 1024 0 0 0 MLII\nrecord.dat 212 200 11 1024 0 0 0 V5\n",
    );
    expect(names).toEqual(new Map([["rossi_maria.dat", "record.dat"]]));
    expect(changes.map(({ field }) => field)).toEqual([
      "record name",
      "base time and date",
      "comments",
      "signal file names",
    ]);
    expect(deidentifyWfdbHeader(bytes, 3600).changes).toEqual([]);
    const header = readWfdbHeader(bytes);
    expect(deidentifyWfdbData(header, "record.dat", record.data).bytes).toEqual(record.data);
  });

  it("refuses multi-segment records, unread formats and skews", () => {
    expect(() => readWfdbHeader(text("multi/3 2 360\n"))).toThrow(UnsupportedSignal);
    expect(() => readWfdbHeader(text("r 1 360\nr.dat 8 200\n"))).toThrow(/format 8/);
    expect(() => readWfdbHeader(text("r 1 360\nr.dat 16:3 200\n"))).toThrow(/skew/);
    expect(() => readWfdbHeader(text("r 2 360\nr.dat 16\n"))).toThrow(/too few/);
  });

  it("zeroes a signal file's prolog", () => {
    const header = readWfdbHeader(text("r 1 100\nr.dat 16+4 200\n"));
    const { bytes, changes } = deidentifyWfdbData(
      header,
      "r.dat",
      new Uint8Array([1, 2, 3, 4, 5, 6]),
    );
    expect([...bytes]).toEqual([0, 0, 0, 0, 5, 6]);
    expect(changes).toEqual([{ field: "prolog", action: "Z" }]);
  });

  it("reads a record through a source", async () => {
    const { bytes } = deidentifyWfdbHeader(record.header, 3600);
    const header = readWfdbHeader(bytes);
    const source = await openSignal(
      [
        {
          id: "h",
          meta: {
            kind: "asset",
            format: "wfdb",
            mediaType: "text/plain",
            signal: {
              container: "wfdb",
              role: "header",
              file: "record.hea",
              duration: 10,
              channels: wfdbChannels(header, 3600),
            },
          },
        },
        {
          id: "d",
          meta: {
            kind: "asset",
            format: "wfdb",
            mediaType: "application/octet-stream",
            signal: { container: "wfdb", role: "data", file: "record.dat" },
          },
        },
      ],
      reader({ h: bytes, d: record.data }),
    );
    expect(source.duration).toBe(10);
    const [mlii] = await source.read(0, 12);
    expect(mlii?.values.length).toBe(3600);
    const peak = Math.round(ECG.rPeak * 360);
    expect(mlii?.values[peak]).toBeCloseTo(Math.round(ecgValue(peak / 360) * 200) / 200, 5);
  });
});

describe("DICOM waveforms", () => {
  const basic: DeidSettings = { profile: "ps3.15-basic", options: [], uidKey, pseudonym: "P-001" };

  it("reads the multiplex group, before and after de-identification", async () => {
    const file = ecgDicom("Rossi^Maria");
    const group = shownGroup(readWaveform(file));
    expect(group.rate).toBe(500);
    expect(group.samples).toBe(5000);
    expect(waveformChannels(group).map((c) => c.label)).toEqual(
      ECG_LEADS.map((lead) => `Lead ${lead}`),
    );
    const result = await deidentifyPart10(file, basic);
    const bytes = new Uint8Array(result.bytes);
    expect(decode(bytes)).not.toContain("Rossi");
    const after = shownGroup(readWaveform(bytes));
    // Channel Label goes with the basic profile: the source codes' meanings name the leads.
    expect(waveformChannels(after)).toEqual(
      ECG_LEADS.map((label) => ({ label, unit: "uV", rate: 500, samples: 5000 })),
    );
    const windows = waveformSamples(
      after,
      bytes.subarray(after.data.offset, after.data.offset + after.data.length),
    );
    expect(windows).toHaveLength(12);
    // Lead II at the first R peak, in µV.
    const peak = ECG.rPeak * 500;
    expect(windows[1]?.values[peak]).toBeCloseTo(
      Math.round((ecgValue(ECG.rPeak, 1) * 1000) / 2.5) * 2.5,
      3,
    );
  });

  it("refuses a file without a waveform", () => {
    const file = ecgDicom("A");
    // Rename the Waveform Sequence's tag (5400,0100) to a private one.
    const at = decode(file).indexOf("\x00\x54\x00\x01SQ");
    const broken = file.slice();
    broken[at] = 0x09;
    broken[at + 1] = 0x00;
    expect(() => readWaveform(broken)).toThrow(/no waveform/);
  });
});
