// WebM and Matroska files (EBML, RFC 8794; Matroska, RFC 9559): the video track's frames for
// players, and de-identification that strips the container's metadata in place.
//
// As for MP4, nothing moves: an element that goes becomes an EBML Void element of the same size
// with its content zeroed, so the seek head's and cues' positions stay valid. Kept: the EBML header,
// the segment's technical information, the first video track and its blocks, cues. Gone: titles,
// dates, muxing and writing applications, file names, tags, attachments, chapters, track and codec
// names, and every other track (audio, subtitles) with its blocks.
import type { FieldChange } from "../file.ts";
import { av1Codec, avcCodec, hevcCodec, vp9CodecFromFrame } from "./codec.ts";
import { type ByteSource, invalid, Reader } from "./source.ts";
import { layOut, type RawSample, typicalGap, type VideoTrack } from "./track.ts";

const ID = {
  ebml: 0x1a45dfa3,
  docType: 0x4282,
  segment: 0x18538067,
  seekHead: 0x114d9b74,
  seek: 0x4dbb,
  seekId: 0x53ab,
  info: 0x1549a966,
  timestampScale: 0x2ad7b1,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  trackNumber: 0xd7,
  trackType: 0x83,
  codecId: 0x86,
  codecPrivate: 0x63a2,
  defaultDuration: 0x23e383,
  contentEncodings: 0x6d80,
  video: 0xe0,
  pixelWidth: 0xb0,
  pixelHeight: 0xba,
  cluster: 0x1f43b675,
  timecode: 0xe7,
  simpleBlock: 0xa3,
  blockGroup: 0xa0,
  block: 0xa1,
  referenceBlock: 0xfb,
  blockDuration: 0x9b,
  cues: 0x1c53bb6b,
  tags: 0x1254c367,
  attachments: 0x1941a469,
  chapters: 0x1043a770,
  void: 0xec,
} as const;

/** The segment's children: an element of unknown size ends where one of them starts. */
const LEVEL_1 = new Set<number>([
  ID.seekHead,
  ID.info,
  ID.tracks,
  ID.cluster,
  ID.cues,
  ID.tags,
  ID.attachments,
  ID.chapters,
  ID.ebml,
  ID.segment,
]);

/** Segment information that names people, places, files or software: it goes. */
const INFO_TEXT = new Map<number, string>([
  [0x7ba9, "Info.Title"],
  [0x4461, "Info.DateUTC"],
  [0x4d80, "Info.MuxingApp"],
  [0x5741, "Info.WritingApp"],
  [0x7384, "Info.SegmentFilename"],
  [0x3c83ab, "Info.PrevFilename"],
  [0x3e83bb, "Info.NextFilename"],
  [0x6924, "Info.ChapterTranslate"],
]);
/** Track entry fields that name the track or its encoder. */
const TRACK_TEXT = new Map<number, string>([
  [0x536e, "TrackEntry.Name"],
  [0x258688, "TrackEntry.CodecName"],
  [0x7446, "TrackEntry.AttachmentLink"],
]);
/** Segment children that go as a whole. */
const REMOVED = new Map<number, string>([
  [ID.tags, "Tags"],
  [ID.attachments, "Attachments"],
  [ID.chapters, "Chapters"],
]);

interface Element {
  readonly id: number;
  readonly start: number;
  readonly dataStart: number;
  readonly end: number;
}

/** An EBML variable-length integer: its length and value (`unknown` when every value bit is 1). */
function vint(bytes: Uint8Array, at: number, keepMarker: boolean) {
  const first = bytes[at];
  if (first === undefined || first === 0) throw invalid("a malformed EBML number");
  const length = Math.clz32(first) - 23;
  if (length > 8 || at + length > bytes.length) throw invalid("a malformed EBML number");
  let value = keepMarker ? first : first & (0xff >> length);
  let ones = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const byte = bytes[at + i] ?? 0;
    value = value * 256 + byte;
    ones &&= byte === 0xff;
  }
  if (value > Number.MAX_SAFE_INTEGER) throw invalid("an EBML number too large");
  return { length, value, unknown: !keepMarker && ones };
}

/** The elements of `[from, to)`. An element of unknown size ends where a level-1 element starts. */
async function* elements(reader: Reader, from: number, to: number): AsyncGenerator<Element> {
  let at = from;
  let count = 0;
  while (at < to) {
    if (++count > 50_000_000) throw invalid("too many elements");
    const head = await reader.upTo(at, Math.min(12, to - at));
    const id = vint(head, 0, true);
    const size = vint(head, id.length, false);
    const dataStart = at + id.length + size.length;
    let end: number;
    if (size.unknown) end = await unknownEnd(reader, id.value, dataStart, to);
    else {
      end = dataStart + size.value;
      if (end > to) throw invalid("an element past the end of its parent");
    }
    yield { id: id.value, start: at, dataStart, end };
    at = end;
  }
}

/** Where an element of unknown size (a live recording's segment or cluster) ends. */
async function unknownEnd(reader: Reader, id: number, from: number, to: number): Promise<number> {
  if (id === ID.segment) return to;
  if (id !== ID.cluster) throw invalid("an element of unknown size");
  let at = from;
  while (at < to) {
    const head = await reader.upTo(at, Math.min(12, to - at));
    const child = vint(head, 0, true);
    if (LEVEL_1.has(child.value)) return at;
    const size = vint(head, child.length, false);
    if (size.unknown) throw invalid("an element of unknown size in a cluster");
    at += child.length + size.length + size.value;
  }
  return to;
}

const read = (reader: Reader, element: Element) =>
  reader.get(element.dataStart, element.end - element.dataStart);

async function uint(reader: Reader, element: Element): Promise<number> {
  const bytes = await read(reader, element);
  if (bytes.length > 7) throw invalid("an unsigned integer too large");
  return bytes.reduce((value, byte) => value * 256 + byte, 0);
}

const text = async (reader: Reader, element: Element) =>
  new TextDecoder("latin1").decode(await read(reader, element)).replace(/\0+$/, "");

async function children(reader: Reader, element: Element): Promise<Element[]> {
  const out: Element[] = [];
  for await (const found of elements(reader, element.dataStart, element.end)) out.push(found);
  return out;
}

interface Track {
  readonly number: number;
  readonly type: number;
  readonly codecId: string;
  readonly codecPrivate?: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly defaultDuration?: number;
  readonly encoded: boolean;
  readonly entry: Element;
}

async function trackEntry(reader: Reader, entry: Element): Promise<Track> {
  let [number, type, width, height] = [0, 0, 0, 0];
  let codecId = "";
  let codecPrivate: Uint8Array | undefined;
  let defaultDuration: number | undefined;
  let encoded = false;
  for (const field of await children(reader, entry)) {
    if (field.id === ID.trackNumber) number = await uint(reader, field);
    else if (field.id === ID.trackType) type = await uint(reader, field);
    else if (field.id === ID.codecId) codecId = await text(reader, field);
    else if (field.id === ID.codecPrivate) codecPrivate = (await read(reader, field)).slice();
    else if (field.id === ID.defaultDuration) defaultDuration = await uint(reader, field);
    else if (field.id === ID.contentEncodings) encoded = true;
    else if (field.id === ID.video) {
      for (const video of await children(reader, field)) {
        if (video.id === ID.pixelWidth) width = await uint(reader, video);
        else if (video.id === ID.pixelHeight) height = await uint(reader, video);
      }
    }
  }
  return {
    number,
    type,
    codecId,
    ...(codecPrivate && { codecPrivate }),
    width,
    height,
    ...(defaultDuration !== undefined && { defaultDuration }),
    encoded,
    entry,
  };
}

interface Parsed {
  readonly segment: Element;
  readonly scale: number;
  readonly video: Track;
  readonly tracks: readonly Track[];
}

/** The EBML header (a WebM or Matroska file), the segment, its timestamp scale and tracks. */
async function parseHead(reader: Reader): Promise<Parsed> {
  let segment: Element | undefined;
  let docType = "";
  for await (const top of elements(reader, 0, reader.size)) {
    if (top.id === ID.ebml) {
      for (const field of await children(reader, top)) {
        if (field.id === ID.docType) docType = await text(reader, field);
      }
    } else if (top.id === ID.segment) {
      segment = top;
      break;
    }
  }
  if (docType !== "webm" && docType !== "matroska") throw invalid("not a WebM or Matroska file");
  if (!segment) throw invalid("a file without a segment");
  let scale = 1_000_000;
  const tracks: Track[] = [];
  for await (const part of elements(reader, segment.dataStart, segment.end)) {
    if (part.id === ID.info) {
      for (const field of await children(reader, part)) {
        if (field.id === ID.timestampScale) scale = await uint(reader, field);
      }
    } else if (part.id === ID.tracks) {
      for (const entry of await children(reader, part)) {
        if (entry.id === ID.trackEntry) tracks.push(await trackEntry(reader, entry));
      }
    } else if (part.id === ID.cluster) break;
  }
  const video = tracks.find((track) => track.type === 1);
  if (!video) throw invalid("a file without a video track");
  if (video.encoded) throw invalid("a video track that is compressed or encrypted");
  if (!(scale > 0)) throw invalid("a timestamp scale of zero");
  return { segment, scale, video, tracks };
}

interface Block {
  readonly element: Element;
  readonly track: number;
  readonly pts: number;
  readonly key: boolean;
  readonly offset: number;
  readonly size: number;
  readonly duration?: number;
  /** Several frames in one block (lacing), which video tracks do not use. */
  readonly laced?: boolean;
}

/** Every block of every cluster, in file (decode) order. */
async function* blocks(reader: Reader, segment: Element): AsyncGenerator<Block> {
  for await (const part of elements(reader, segment.dataStart, segment.end)) {
    if (part.id !== ID.cluster) continue;
    let timecode = 0;
    for await (const field of elements(reader, part.dataStart, part.end)) {
      if (field.id === ID.timecode) timecode = await uint(reader, field);
      else if (field.id === ID.simpleBlock) {
        yield await block(reader, field, field, timecode, undefined, true);
      } else if (field.id === ID.blockGroup) {
        let inner: Element | undefined;
        let referenced = false;
        let duration: number | undefined;
        for (const member of await children(reader, field)) {
          if (member.id === ID.block) inner = member;
          else if (member.id === ID.referenceBlock) referenced = true;
          else if (member.id === ID.blockDuration) duration = await uint(reader, member);
        }
        if (inner) yield await block(reader, field, inner, timecode, duration, !referenced);
      }
    }
  }
}

async function block(
  reader: Reader,
  element: Element,
  inner: Element,
  timecode: number,
  duration: number | undefined,
  key: boolean,
): Promise<Block> {
  const head = await reader.upTo(inner.dataStart, 12);
  const track = vint(head, 0, false);
  if (track.length + 3 > head.length) throw invalid("a truncated block");
  const relative = ((((head[track.length] ?? 0) << 8) | (head[track.length + 1] ?? 0)) << 16) >> 16;
  const flags = head[track.length + 2] ?? 0;
  const offset = inner.dataStart + track.length + 3;
  return {
    element,
    track: track.value,
    pts: timecode + relative,
    key: inner === element ? (flags & 0x80) !== 0 : key,
    offset,
    size: inner.end - offset,
    ...(duration !== undefined && { duration }),
    ...((flags & 0x06) !== 0 && { laced: true }),
  };
}

/** The WebCodecs codec string and decoder description of a track. */
async function codecOf(reader: Reader, track: Track, first: RawSample | undefined) {
  const record = track.codecPrivate;
  switch (track.codecId) {
    case "V_VP8":
      return { codec: "vp8" };
    case "V_VP9": {
      if (!first) throw invalid("a VP9 track without frames");
      return { codec: vp9CodecFromFrame(await reader.get(first.offset, Math.min(first.size, 4))) };
    }
    case "V_AV1":
      if (!record) throw invalid("an AV1 track without its configuration");
      return { codec: av1Codec(record) };
    case "V_MPEG4/ISO/AVC":
      if (!record) throw invalid("an AVC track without its configuration");
      return { codec: avcCodec(record), description: record };
    case "V_MPEGH/ISO/HEVC":
      if (!record) throw invalid("an HEVC track without its configuration");
      return { codec: hevcCodec(record), description: record };
    default:
      throw invalid(`a video codec the viewer does not decode (${track.codecId})`);
  }
}

/** The video track of a WebM or Matroska file read from `source`, for a player. */
export async function webmTrack(source: ByteSource): Promise<VideoTrack> {
  const reader = new Reader(source);
  const { segment, scale, video } = await parseHead(reader);
  const raw: RawSample[] = [];
  let lastDuration: number | undefined;
  for await (const found of blocks(reader, segment)) {
    if (found.track !== video.number) continue;
    if (found.laced) throw invalid("a laced video block");
    raw.push({ offset: found.offset, size: found.size, key: found.key, pts: found.pts });
    if (found.duration !== undefined) lastDuration = found.duration;
  }
  if (raw.length === 0) throw invalid("a video track without frames");
  const { codec, description } = await codecOf(reader, video, raw[0]);
  const sorted = raw.map(({ pts }) => pts).sort((a, b) => a - b);
  const last =
    video.defaultDuration !== undefined
      ? video.defaultDuration / scale
      : (lastDuration ?? typicalGap(sorted));
  return layOut(
    {
      container: "webm",
      codec,
      ...(description && { description: description.slice() }),
      width: video.width,
      height: video.height,
    },
    raw,
    scale / 1e9,
    last || 1,
  );
}

/** Writes a Void element over `[start, end)` (at least 2 bytes), its content zeroed. */
function voidElement(out: Uint8Array, start: number, end: number): void {
  const length = end - start;
  if (length < 2) throw invalid("an element too short to clear");
  out.fill(0, start, end);
  out[start] = ID.void;
  if (length - 2 <= 126) {
    out[start + 1] = 0x80 | (length - 2);
    return;
  }
  // An 8-byte size: 0x01 then seven bytes of the content's length.
  out[start + 1] = 0x01;
  let size = length - 9;
  for (let i = 8; i >= 2; i--) {
    out[start + i] = size % 256;
    size = Math.floor(size / 256);
  }
}

export interface WebmDeid {
  readonly bytes: Uint8Array;
  readonly changes: FieldChange[];
  readonly track: VideoTrack;
}

/**
 * De-identifies a WebM or Matroska file (spec §7: container metadata stripped). The input is not
 * changed. Fails with `DeidError("format")` on files it cannot read and on video tracks whose
 * codec WebCodecs players do not take.
 */
export async function deidentifyWebm(input: Uint8Array): Promise<WebmDeid> {
  const out = input.slice();
  const changes: FieldChange[] = [];
  const reader = new Reader({ size: out.length, read: async (s, e) => out.subarray(s, e) });
  // The track first, from the untouched copy: it fails before anything is changed.
  const track = await webmTrack({ size: out.length, read: async (s, e) => out.subarray(s, e) });
  const { segment, video, tracks } = await parseHead(reader);
  const removedTracks = new Set(
    tracks.filter((entry) => entry !== video).map((entry) => entry.number),
  );
  const clear = (element: Element, field: string) => {
    voidElement(out, element.start, element.end);
    changes.push({ field, action: "X" });
  };
  // Collected first and cleared after: clearing while walking would change what is read.
  const cleared: [Element, string][] = [];
  for await (const part of elements(reader, segment.dataStart, segment.end)) {
    const removed = REMOVED.get(part.id);
    if (removed) cleared.push([part, removed]);
    else if (part.id === ID.info) {
      for (const field of await children(reader, part)) {
        const name = INFO_TEXT.get(field.id);
        if (name) cleared.push([field, name]);
      }
    } else if (part.id === ID.seekHead) {
      for (const seek of await children(reader, part)) {
        if (seek.id !== ID.seek) continue;
        for (const field of await children(reader, seek)) {
          if (field.id !== ID.seekId) continue;
          const target = (await read(reader, field)).reduce((value, byte) => value * 256 + byte, 0);
          if (REMOVED.has(target)) cleared.push([seek, "SeekHead.Seek"]);
        }
      }
    } else if (part.id === ID.tracks) {
      for (const entry of await children(reader, part)) {
        if (entry.id !== ID.trackEntry) continue;
        const found = tracks.find((candidate) => candidate.entry.start === entry.start);
        if (found && found !== video) {
          cleared.push([entry, `TrackEntry (${trackKind(found.type)})`]);
          continue;
        }
        for (const field of await children(reader, entry)) {
          const name = TRACK_TEXT.get(field.id);
          if (name) cleared.push([field, name]);
        }
      }
    } else if (
      part.id !== ID.cluster &&
      part.id !== ID.cues &&
      part.id !== ID.void &&
      part.id !== ID.seekHead
    ) {
      cleared.push([part, `Segment.${part.id.toString(16)}`]);
    }
  }
  if (removedTracks.size > 0) {
    for await (const found of blocks(reader, segment)) {
      if (removedTracks.has(found.track)) cleared.push([found.element, "Block (other track)"]);
    }
  }
  for (const [element, field] of cleared) clear(element, field);
  return { bytes: out, changes, track };
}

const trackKind = (type: number) =>
  ({ 1: "video", 2: "audio", 17: "subtitle", 18: "buttons", 33: "logo", 34: "metadata" })[type] ??
  "other";
