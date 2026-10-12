// MP4 (ISO base media file format, ISO/IEC 14496-12) and QuickTime files: the video track's sample
// table for players, and de-identification that strips the container's metadata in place.
//
// De-identification never moves a byte that a sample table points to: a box that goes becomes a
// `free` box of the same size with its content zeroed, so every chunk offset stays valid whether
// `moov` comes before or after `mdat`. Kept: the file type, the first video track's description
// and sample tables, and the media data. Gone: user data (`udta`: titles, comments, authors, GPS
// locations), metadata (`meta`, `uuid` boxes such as XMP), creation and modification times, handler
// and compressor names, and every other track (audio, text, timecode, sensor data), whose samples
// are zeroed in `mdat`. Fragmented files (`moof`) are refused.
import type { FieldChange } from "../file.ts";
import { av1Codec, avcCodec, hevcCodec, vp9CodecFromRecord } from "./codec.ts";
import { ascii4, type ByteSource, invalid, Reader, s32, u16, u32, u64 } from "./source.ts";
import { layOut, type RawSample, type VideoTrack } from "./track.ts";

export interface Box {
  readonly type: string;
  /** Offsets in the bytes the box was read from. */
  readonly start: number;
  readonly header: number;
  readonly end: number;
}

/** The boxes in `[from, to)` of `bytes`. */
export function boxes(bytes: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  let at = from;
  while (at < to) {
    if (to - at < 8) throw invalid("a truncated box");
    let size = u32(bytes, at);
    const type = ascii4(bytes, at + 4);
    let header = 8;
    if (size === 1) {
      size = u64(bytes, at + 8);
      header = 16;
    } else if (size === 0) size = to - at;
    if (size < header || at + size > to) throw invalid(`a box ${type} of a wrong size`);
    out.push({ type, start: at, header, end: at + size });
    at += size;
  }
  return out;
}

const children = (bytes: Uint8Array, box: Box, skip = 0) =>
  boxes(bytes, box.start + box.header + skip, box.end);
const child = (bytes: Uint8Array, box: Box, type: string, skip = 0) =>
  children(bytes, box, skip).find((found) => found.type === type);
const payload = (bytes: Uint8Array, box: Box) => bytes.subarray(box.start + box.header, box.end);

/** Containers whose `moof` or `mvex` make a fragmented file. */
const FRAGMENTS = new Set(["moof", "mvex", "mfra", "sidx", "styp", "ssix", "prft"]);

/** Top-level boxes: where `moov` is, and whether the file is one. */
async function topLevel(reader: Reader): Promise<Box[]> {
  const found: Box[] = [];
  let at = 0;
  while (at < reader.size) {
    const head = await reader.upTo(at, 16);
    if (head.length < 8) throw invalid("a truncated box");
    let size = u32(head, 0);
    const type = ascii4(head, 4);
    let header = 8;
    if (size === 1) {
      size = u64(head, 8);
      header = 16;
    } else if (size === 0) size = reader.size - at;
    if (size < header || at + size > reader.size) throw invalid(`a box ${type} of a wrong size`);
    found.push({ type, start: at, header, end: at + size });
    at += size;
    if (found.length > 100_000) throw invalid("too many boxes");
  }
  if (found[0]?.type !== "ftyp" && !found.some(({ type }) => type === "moov")) {
    throw invalid("not an MP4 file");
  }
  if (found.some(({ type }) => FRAGMENTS.has(type))) throw invalid("a fragmented MP4 file");
  return found;
}

/** The handler type (`vide`, `soun`, …) of a track. */
function handlerOf(bytes: Uint8Array, trak: Box): string {
  const mdia = child(bytes, trak, "mdia");
  const hdlr = mdia && child(bytes, mdia, "hdlr");
  return hdlr ? ascii4(bytes, hdlr.start + hdlr.header + 8) : "";
}

/** The sample table of a track: each sample's offset, size, decode and composition times. */
function sampleTable(bytes: Uint8Array, trak: Box) {
  const mdia = child(bytes, trak, "mdia");
  const minf = mdia && child(bytes, mdia, "minf");
  const stbl = minf && child(bytes, minf, "stbl");
  const mdhd = mdia && child(bytes, mdia, "mdhd");
  if (!stbl || !mdhd) throw invalid("a track without a sample table");
  const header = payload(bytes, mdhd);
  const timescale = header[0] === 1 ? u32(header, 20) : u32(header, 12);
  if (!(timescale > 0)) throw invalid("a track without a timescale");
  const table = (type: string) => {
    const box = child(bytes, stbl, type);
    return box && payload(bytes, box);
  };

  const stsz = table("stsz");
  const stz2 = table("stz2");
  const sizes: number[] = [];
  if (stsz) {
    const fixed = u32(stsz, 4);
    const count = u32(stsz, 8);
    if (count > 10_000_000) throw invalid("too many samples");
    for (let i = 0; i < count; i++) sizes.push(fixed || u32(stsz, 12 + 4 * i));
  } else if (stz2) {
    const field = stz2[7] ?? 0;
    const count = u32(stz2, 8);
    if (![4, 8, 16].includes(field) || count > 10_000_000) throw invalid("a malformed stz2 box");
    for (let i = 0; i < count; i++) {
      if (field === 16) sizes.push(u16(stz2, 12 + 2 * i));
      else if (field === 8) sizes.push(stz2[12 + i] ?? 0);
      else sizes.push(((stz2[12 + (i >> 1)] ?? 0) >> (i % 2 ? 0 : 4)) & 0xf);
    }
  } else throw invalid("a track without sample sizes");
  const count = sizes.length;

  const stco = table("stco");
  const co64 = table("co64");
  const chunks: number[] = [];
  if (stco) for (let i = 0, n = u32(stco, 4); i < n; i++) chunks.push(u32(stco, 8 + 4 * i));
  else if (co64) for (let i = 0, n = u32(co64, 4); i < n; i++) chunks.push(u64(co64, 8 + 8 * i));
  else throw invalid("a track without chunk offsets");

  const stsc = table("stsc");
  if (!stsc) throw invalid("a track without sample-to-chunk entries");
  const runs: { first: number; samples: number }[] = [];
  for (let i = 0, n = u32(stsc, 4); i < n; i++) {
    runs.push({ first: u32(stsc, 8 + 12 * i), samples: u32(stsc, 12 + 12 * i) });
  }
  const offsets: number[] = [];
  for (const [r, run] of runs.entries()) {
    const last = (runs[r + 1]?.first ?? chunks.length + 1) - 1;
    for (let chunk = run.first; chunk <= last && offsets.length < count; chunk++) {
      let offset = chunks[chunk - 1];
      if (offset === undefined) throw invalid("a sample-to-chunk entry past the chunks");
      for (let s = 0; s < run.samples && offsets.length < count; s++) {
        offsets.push(offset);
        offset += sizes[offsets.length - 1] ?? 0;
      }
    }
  }
  if (offsets.length !== count) throw invalid("chunks that do not hold every sample");

  const stts = table("stts");
  if (!stts) throw invalid("a track without sample durations");
  const durations: number[] = [];
  for (let i = 0, n = u32(stts, 4); i < n && durations.length < count; i++) {
    const [times, delta] = [u32(stts, 8 + 8 * i), u32(stts, 12 + 8 * i)];
    for (let t = 0; t < times && durations.length < count; t++) durations.push(delta);
  }
  while (durations.length < count) durations.push(durations.at(-1) ?? 0);

  const ctts = table("ctts");
  const shifts: number[] = [];
  if (ctts) {
    const signed = ctts[0] === 1;
    for (let i = 0, n = u32(ctts, 4); i < n && shifts.length < count; i++) {
      const times = u32(ctts, 8 + 8 * i);
      const shift = signed ? s32(ctts, 12 + 8 * i) : u32(ctts, 12 + 8 * i);
      for (let t = 0; t < times && shifts.length < count; t++) shifts.push(shift);
    }
  }

  const stss = table("stss");
  let keys: Set<number> | undefined;
  if (stss) {
    keys = new Set();
    for (let i = 0, n = u32(stss, 4); i < n; i++) keys.add(u32(stss, 8 + 4 * i) - 1);
  }
  return { timescale, sizes, offsets, durations, shifts, keys, stbl };
}

/** The first video track's `trak` box among `moov`'s. */
function videoTrak(bytes: Uint8Array, moov: Box): Box {
  const trak = children(bytes, moov).find(
    (box) => box.type === "trak" && handlerOf(bytes, box) === "vide",
  );
  if (!trak) throw invalid("an MP4 file without a video track");
  return trak;
}

/** Codec configuration boxes by sample entry type. */
const CONFIG: Readonly<Record<string, string>> = {
  avc1: "avcC",
  avc3: "avcC",
  hvc1: "hvcC",
  hev1: "hvcC",
  vp09: "vpcC",
  av01: "av1C",
};

/** A visual sample entry's children start after its 78 bytes of fields. */
const VISUAL_ENTRY = 78;

/** The video track of an MP4 file read from `source`, for a player. */
export async function mp4Track(source: ByteSource): Promise<VideoTrack> {
  const reader = new Reader(source);
  const moovBox = (await topLevel(reader)).find(({ type }) => type === "moov");
  if (!moovBox) throw invalid("an MP4 file without a movie box");
  if (moovBox.end - moovBox.start > 256 * 1024 * 1024) throw invalid("a movie box too large");
  const bytes = await source.read(moovBox.start, moovBox.end);
  const moov = { ...moovBox, start: 0, end: bytes.length };
  return trackOf(bytes, videoTrak(bytes, moov));
}

function trackOf(bytes: Uint8Array, trak: Box): VideoTrack {
  const table = sampleTable(bytes, trak);
  const stsd = child(bytes, table.stbl, "stsd");
  if (!stsd) throw invalid("a track without sample descriptions");
  const entry = children(bytes, stsd, 8)[0];
  if (!entry) throw invalid("a track without a sample description");
  const fields = entry.start + entry.header;
  const width = u16(bytes, fields + 24);
  const height = u16(bytes, fields + 26);
  const configType = CONFIG[entry.type];
  if (!configType) throw invalid(`a video codec the viewer does not decode (${entry.type})`);
  const config = boxes(bytes, fields + VISUAL_ENTRY, entry.end).find(
    ({ type }) => type === configType,
  );
  if (!config) throw invalid(`a ${entry.type} sample entry without ${configType}`);
  const record = payload(bytes, config);
  let codec: string;
  let description: Uint8Array | undefined;
  if (configType === "avcC") [codec, description] = [avcCodec(record, entry.type), record.slice()];
  else if (configType === "hvcC") {
    [codec, description] = [hevcCodec(record, entry.type), record.slice()];
  } else if (configType === "vpcC") codec = vp9CodecFromRecord(record);
  else codec = av1Codec(record);
  if (!(width > 0 && height > 0)) throw invalid("a video track without a size");

  const raw: RawSample[] = [];
  let dts = 0;
  for (const [i, size] of table.sizes.entries()) {
    raw.push({
      offset: table.offsets[i] ?? 0,
      size,
      key: table.keys ? table.keys.has(i) : true,
      pts: dts + (table.shifts[i] ?? 0),
    });
    dts += table.durations[i] ?? 0;
  }
  const lastShown = raw.reduce(
    (best, sample, i) => (sample.pts >= (raw[best]?.pts ?? 0) ? i : best),
    0,
  );
  return layOut(
    { container: "mp4", codec, ...(description && { description }), width, height },
    raw,
    1 / table.timescale,
    table.durations[lastShown] ?? 0,
  );
}

/** Boxes that hold a track's media description: kept, with names and times cleared. */
const KEPT_TRACK = new Set(["tkhd", "edts", "mdia"]);
const KEPT_MEDIA = new Set(["mdhd", "hdlr", "minf"]);
const KEPT_MEDIA_INFO = new Set(["vmhd", "dinf", "stbl", "hdlr"]);
/** Top-level boxes kept as they are (`free` and `skip` are zeroed). */
const KEPT_TOP = new Set(["ftyp", "moov", "mdat", "free", "skip", "wide"]);
/** Sample entry children that carry identifying text, if any. */
const ENTRY_TEXT = new Set(["udta", "meta", "uuid"]);

export interface Mp4Deid {
  readonly bytes: Uint8Array;
  readonly changes: FieldChange[];
  readonly track: VideoTrack;
}

/**
 * De-identifies an MP4 or QuickTime file (spec §7: container metadata stripped). The input is not
 * changed. Fails with `DeidError("format")` on files it cannot read (fragmented files included)
 * and on video tracks whose codec WebCodecs players do not take.
 */
export async function deidentifyMp4(input: Uint8Array): Promise<Mp4Deid> {
  const out = input.slice();
  const changes: FieldChange[] = [];
  const change = (field: string, action: FieldChange["action"]) => changes.push({ field, action });
  const reader = new Reader({ size: out.length, read: async (s, e) => out.subarray(s, e) });
  const top = await topLevel(reader);
  const moov = top.find(({ type }) => type === "moov");
  if (!moov) throw invalid("an MP4 file without a movie box");
  const video = videoTrak(out, moov);
  const track = trackOf(out, video);

  /** Turns a box into a `free` box of the same size, its content zeroed. */
  const free = (box: Box) => {
    out.set([0x66, 0x72, 0x65, 0x65], box.start + 4);
    out.fill(0, box.start + box.header, box.end);
  };
  const zeroText = (from: number, to: number, field: string) => {
    if (out.subarray(from, to).some((byte) => byte !== 0)) {
      out.fill(0, from, to);
      change(field, "Z");
    }
  };
  /** Creation and modification times of `mvhd`, `tkhd` and `mdhd`. */
  const zeroTimes = (box: Box) => {
    const at = box.start + box.header;
    const long = out[at] === 1;
    zeroText(at + 4, at + (long ? 20 : 12), `${box.type}.times`);
  };
  /** A handler's name, after version, flags, pre_defined, handler type and reserved bytes. */
  const zeroHandlerName = (box: Box) => zeroText(box.start + box.header + 24, box.end, "hdlr.name");

  for (const box of top) {
    if (box.type === "free" || box.type === "skip") {
      zeroText(box.start + box.header, box.end, box.type);
    } else if (!KEPT_TOP.has(box.type)) {
      free(box);
      change(box.type, "X");
    }
  }
  for (const box of children(out, moov)) {
    if (box.type === "mvhd") zeroTimes(box);
    else if (box.type === "trak" && box.start === video.start) {
      for (const part of children(out, box)) {
        if (part.type === "tkhd") zeroTimes(part);
        else if (part.type === "mdia") {
          for (const media of children(out, part)) {
            if (media.type === "mdhd") zeroTimes(media);
            else if (media.type === "hdlr") zeroHandlerName(media);
            else if (media.type === "minf") {
              for (const info of children(out, media)) {
                if (info.type === "hdlr") zeroHandlerName(info);
                else if (info.type === "dinf") checkReferences(out, info);
                else if (info.type === "stbl") cleanEntries(info);
                else if (!KEPT_MEDIA_INFO.has(info.type)) {
                  free(info);
                  change(`minf.${info.type}`, "X");
                }
              }
            } else if (!KEPT_MEDIA.has(media.type)) {
              free(media);
              change(`mdia.${media.type}`, "X");
            }
          }
        } else if (!KEPT_TRACK.has(part.type)) {
          free(part);
          change(`trak.${part.type}`, "X");
        }
      }
    } else if (box.type === "trak") {
      // Another track: its samples are zeroed in the media data, then the track goes.
      const handler = handlerOf(out, box) || "unknown";
      try {
        const table = sampleTable(out, box);
        for (const [i, size] of table.sizes.entries()) {
          const offset = table.offsets[i] ?? 0;
          out.fill(0, Math.min(offset, out.length), Math.min(offset + size, out.length));
        }
      } catch {
        // A track without a readable sample table has no samples to clear.
      }
      free(box);
      change(`trak (${handler})`, "X");
    } else if (box.type !== "iods") {
      free(box);
      change(`moov.${box.type}`, "X");
    }
  }

  /** Compressor names and text boxes of the video track's sample entries. */
  function cleanEntries(stbl: Box) {
    for (const table of children(out, stbl)) {
      if (table.type !== "stsd") continue;
      for (const entry of children(out, table, 8)) {
        const fields = entry.start + entry.header;
        if (fields + VISUAL_ENTRY > entry.end) continue;
        zeroText(fields + 42, fields + 74, "compressorname");
        for (const inner of boxes(out, fields + VISUAL_ENTRY, entry.end)) {
          if (ENTRY_TEXT.has(inner.type)) {
            free(inner);
            change(`${entry.type}.${inner.type}`, "X");
          }
        }
      }
    }
  }
  return { bytes: out, changes, track };
}

/** Data references must be in the file itself (flag 1): a URL to another file is refused. */
function checkReferences(bytes: Uint8Array, dinf: Box): void {
  const dref = child(bytes, dinf, "dref");
  if (!dref) return;
  for (const entry of children(bytes, dref, 8)) {
    const flags = u32(bytes, entry.start + entry.header) & 0xffffff;
    if ((flags & 1) === 0) throw invalid("a track whose media data is in another file");
  }
}
