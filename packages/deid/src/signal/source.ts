/**
 * A recording as viewers read it (WP-91): its channels and samples over any stretch of time, read
 * by range through the host's decrypting reader in chunks of about ten seconds, kept in memory.
 * DICOM waveforms are small and read whole.
 */
import type { AssetMeta, SignalChannel, SignalRecording } from "@yggdrasil/specs";
import { invalidSignal, type SignalWindow } from "./common.ts";
import { readWaveform, shownGroup, waveformChannels, waveformSamples } from "./dicom.ts";
import { edfChannels, edfHeaderBytes, edfRecords, edfSamples, readEdfHeader } from "./edf.ts";
import { readWfdbHeader, wfdbChannels, wfdbFiles, wfdbRange, wfdbSamples } from "./wfdb.ts";

export interface SignalSource {
  readonly channels: readonly SignalChannel[];
  /** Seconds. */
  readonly duration: number;
  /** Every channel's samples covering at least seconds `[start, end)` of the recording. */
  read(start: number, end: number): Promise<SignalWindow[]>;
}

export interface SignalAsset {
  readonly id: string;
  readonly meta: AssetMeta;
}

export type ReadAsset = (id: string, start?: number, end?: number) => Promise<Uint8Array>;

/** Seconds a chunk covers, about. */
const CHUNK_SECONDS = 10;
/** Chunks kept. */
const CHUNKS_KEPT = 48;

/** The recording a series' assets hold: its header asset's (or only asset's) `signal`. */
export function recordingOf(
  assets: readonly SignalAsset[],
): { asset: SignalAsset; signal: SignalRecording } | undefined {
  for (const asset of assets) {
    const signal = asset.meta.signal;
    if (signal && "channels" in signal) return { asset, signal };
  }
  return undefined;
}

/** Joins chunks' windows of each channel into one window per channel. */
function join(parts: readonly SignalWindow[][], channels: number): SignalWindow[] {
  return Array.from({ length: channels }, (_, c) => {
    const pieces = parts.map((part) => part[c]).filter((piece) => piece !== undefined);
    const first = pieces[0];
    if (!first) return { start: 0, rate: 1, values: new Float32Array(0) };
    if (pieces.length === 1) return first;
    const values = new Float32Array(pieces.reduce((sum, piece) => sum + piece.values.length, 0));
    let at = 0;
    for (const piece of pieces) {
      values.set(piece.values, at);
      at += piece.values.length;
    }
    return { start: first.start, rate: first.rate, values };
  });
}

/** A cache of chunks by index, the least recently used dropped first. */
function chunked(
  count: number,
  load: (index: number) => Promise<SignalWindow[]>,
  seconds: number,
  channels: number,
) {
  const cache = new Map<number, Promise<SignalWindow[]>>();
  const chunk = (index: number) => {
    let found = cache.get(index);
    if (found) cache.delete(index);
    else found = load(index);
    cache.set(index, found);
    found.catch(() => cache.delete(index));
    while (cache.size > CHUNKS_KEPT) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return found;
  };
  return async (start: number, end: number) => {
    const first = Math.max(0, Math.min(count - 1, Math.floor(start / seconds)));
    const last = Math.max(first, Math.min(count - 1, Math.ceil(end / seconds) - 1));
    const parts: SignalWindow[][] = [];
    for (let index = first; index <= last; index++) parts.push(await chunk(index));
    return join(parts, channels);
  };
}

/** Opens a series' recording for reading. */
export async function openSignal(
  assets: readonly SignalAsset[],
  read: ReadAsset,
): Promise<SignalSource> {
  const found = recordingOf(assets);
  if (!found) throw invalidSignal("The series holds no recording");
  const { asset, signal } = found;
  switch (signal.container) {
    case "edf":
    case "bdf": {
      const head = await read(asset.id, 0, 256);
      const header = readEdfHeader(
        await read(asset.id, 0, edfHeaderBytes(head)),
        Number.MAX_SAFE_INTEGER,
      );
      const perChunk = Math.max(1, Math.ceil(CHUNK_SECONDS / header.recordDuration));
      const channels = edfChannels(header);
      const all = channels.map((_, index) => index);
      const seconds = perChunk * header.recordDuration;
      return {
        channels,
        duration: header.records * header.recordDuration,
        read: chunked(
          Math.ceil(header.records / perChunk),
          async (index) => {
            const [first, last] = edfRecords(header, index * seconds, (index + 1) * seconds);
            const bytes = await read(
              asset.id,
              header.headerBytes + first * header.recordBytes,
              header.headerBytes + last * header.recordBytes,
            );
            return edfSamples(header, bytes, first, all);
          },
          seconds,
          channels.length,
        ),
      };
    }
    case "wfdb": {
      const header = readWfdbHeader(await read(asset.id));
      const files = new Map<string, string>();
      for (const item of assets) {
        const data = item.meta.signal;
        if (data && "role" in data && data.role === "data") files.set(data.file, item.id);
      }
      for (const file of wfdbFiles(header)) {
        if (!files.has(file)) throw invalidSignal(`The record's signal file ${file} is missing`);
      }
      const frames = Math.max(
        ...signal.channels.map((c, i) => c.samples / (header.signals[i]?.spf ?? 1)),
      );
      const channels = wfdbChannels(header, frames);
      const perChunk = Math.max(1, Math.round(CHUNK_SECONDS * header.frequency));
      const seconds = perChunk / header.frequency;
      return {
        channels,
        duration: frames / header.frequency,
        read: chunked(
          Math.ceil(frames / perChunk),
          async (index) => {
            const first = index * perChunk;
            const last = Math.min(frames, first + perChunk);
            const out: SignalWindow[] = [];
            for (const file of wfdbFiles(header)) {
              const range = wfdbRange(header, file, first, last);
              const bytes = await read(files.get(file) ?? "", range.start, range.end);
              for (const [i, window] of wfdbSamples(header, file, bytes, first, range.skip)) {
                out[i] = window;
              }
            }
            return out;
          },
          seconds,
          channels.length,
        ),
      };
    }
    case "dicom": {
      const bytes = await read(asset.id);
      const group = shownGroup(readWaveform(bytes));
      const windows = waveformSamples(
        group,
        bytes.subarray(group.data.offset, group.data.offset + group.data.length),
      );
      return {
        channels: waveformChannels(group),
        duration: group.samples / group.rate,
        read: async () => windows,
      };
    }
  }
}
