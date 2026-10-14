/**
 * The signal plugin's sample for the wizard's workspace preview (WP-106): a synthetic recording
 * as a plain EDF file, made in the page. Its header names no one (EDF's "X" placeholders).
 */
import type { PreviewSeries } from "@yggdrasil/plugin-api";
import type { SignalChannel } from "@yggdrasil/specs";

/** Channels of the sample: label, unit, physical range, rate, and the wave each one draws. */
const CHANNELS = [
  {
    label: "EEG Fp1-F7",
    unit: "uV",
    min: -500,
    max: 500,
    rate: 256,
    wave: (t: number) => 50 * Math.sin(2 * Math.PI * 10 * t),
  },
  {
    label: "EEG T7-P7",
    unit: "uV",
    min: -500,
    max: 500,
    rate: 256,
    wave: (t: number) => 40 * Math.sin(2 * Math.PI * 6 * t),
  },
  { label: "ECG", unit: "mV", min: -5, max: 5, rate: 128, wave: (t: number) => heartbeat(t) },
] as const;

/** Data records of one second each. */
export const SAMPLE_SIGNAL = { seconds: 10 } as const;

/** A heartbeat at 72 per minute: a narrow R wave and a broad T wave. */
function heartbeat(t: number): number {
  const phase = (t * 72) / 60 - Math.floor((t * 72) / 60);
  return (
    1.2 * Math.exp(-((phase - 0.2) ** 2) / 0.0004) + 0.3 * Math.exp(-((phase - 0.5) ** 2) / 0.004)
  );
}

/** The recording as EDF: a header of 256 bytes per signal plus one, then the data records. */
export function sampleEdf(): Uint8Array<ArrayBuffer> {
  const records = SAMPLE_SIGNAL.seconds;
  const pad = (value: string | number, width: number) =>
    String(value).padEnd(width, " ").slice(0, width);
  const count = CHANNELS.length;
  const header = [
    pad("0", 8),
    pad("X X X X", 80),
    pad("Startdate X X X X", 80),
    "01.01.85",
    "00.00.00",
    pad(256 * (count + 1), 8),
    pad("", 44),
    pad(records, 8),
    pad(1, 8),
    pad(count, 4),
    ...CHANNELS.map((c) => pad(c.label, 16)),
    ...CHANNELS.map(() => pad("", 80)),
    ...CHANNELS.map((c) => pad(c.unit, 8)),
    ...CHANNELS.map((c) => pad(c.min, 8)),
    ...CHANNELS.map((c) => pad(c.max, 8)),
    ...CHANNELS.map(() => pad(-32768, 8)),
    ...CHANNELS.map(() => pad(32767, 8)),
    ...CHANNELS.map(() => pad("", 80)),
    ...CHANNELS.map((c) => pad(c.rate, 8)),
    ...CHANNELS.map(() => pad("", 32)),
  ].join("");
  const recordBytes = CHANNELS.reduce((sum, c) => sum + c.rate * 2, 0);
  const out = new Uint8Array(header.length + records * recordBytes);
  out.set(new TextEncoder().encode(header));
  const view = new DataView(out.buffer);
  let at = header.length;
  for (let r = 0; r < records; r++) {
    for (const { min, max, rate, wave } of CHANNELS) {
      for (let i = 0; i < rate; i++) {
        const value = Math.max(min, Math.min(max, wave(r + i / rate)));
        view.setInt16(at, Math.round(((value - min) / (max - min)) * 65535 - 32768), true);
        at += 2;
      }
    }
  }
  return out;
}

/** One series holding the recording, with the structure ingest would record. */
export function signalSamples(): PreviewSeries[] {
  const seconds = SAMPLE_SIGNAL.seconds;
  return [
    {
      key: "recording",
      assets: [
        {
          key: "recording",
          meta: {
            kind: "asset",
            format: "edf",
            mediaType: "application/octet-stream",
            signal: {
              container: "edf",
              duration: seconds,
              channels: CHANNELS.map(({ label, unit, rate }) => ({
                label,
                unit,
                rate,
                samples: rate * seconds,
              })) as [SignalChannel, ...SignalChannel[]],
            },
          },
          bytes: sampleEdf,
        },
      ],
    },
  ];
}
