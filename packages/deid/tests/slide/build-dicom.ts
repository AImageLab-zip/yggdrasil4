/**
 * A small DICOM Part 10 writer for slide fixtures (tests and `make-dicom-fixtures.ts`): explicit
 * VR little endian (or implicit, for the data set), elements in the order given, sequences of
 * defined length, and pixel data native or encapsulated, with a Basic Offset Table, an Extended
 * Offset Table or none.
 */

/** An element: tag (`0x00280010`), VR and value (text, numbers, bytes, or a sequence's items). */
export type Element = readonly [
  number,
  string,
  string | readonly number[] | Uint8Array | Element[][],
];

export interface DicomFile {
  readonly transferSyntax: string;
  readonly elements: readonly Element[];
  /** Frames, each one fragment (or `fragments` per frame); native frames are concatenated. */
  readonly frames?: readonly Uint8Array[];
  readonly encapsulated?: boolean;
  /** The offset table of encapsulated pixel data: Basic (default), Extended, or none. */
  readonly table?: "basic" | "extended" | "none";
  /** Fragments per encapsulated frame (default 1): a frame split into this many items. */
  readonly fragments?: number;
  /** The data set in implicit VR little endian (native pixel data only). */
  readonly implicit?: boolean;
}

const LONG = new Set("OB OD OF OL OV OW SQ SV UC UN UR UT UV".split(" "));
const TEXT = new Set("AE AS CS DA DS DT IS LO LT PN SH ST TM UC UI UR UT".split(" "));

class Out {
  private parts: Uint8Array[] = [];
  size = 0;

  bytes(bytes: Uint8Array): void {
    this.parts.push(bytes);
    this.size += bytes.length;
  }

  u16(value: number): void {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, value, true);
    this.bytes(b);
  }

  u32(value: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, value, true);
    this.bytes(b);
  }

  tag(tag: number): void {
    this.u16(tag >>> 16);
    this.u16(tag & 0xffff);
  }

  result(): Uint8Array {
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const part of this.parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
}

function valueBytes(vr: string, value: Element[2]): Uint8Array {
  if (value instanceof Uint8Array) return pad(value, 0);
  if (typeof value === "string") {
    return pad(new TextEncoder().encode(value), vr === "UI" ? 0 : 0x20);
  }
  if (TEXT.has(vr)) return pad(new TextEncoder().encode((value as number[]).join("\\")), 0x20);
  const numbers = value as readonly number[];
  const size = { US: 2, SS: 2, UL: 4, SL: 4, FL: 4, FD: 8, OV: 8, UV: 8 }[vr] ?? 1;
  const out = new Uint8Array(numbers.length * size);
  const dv = new DataView(out.buffer);
  numbers.forEach((n, i) => {
    if (vr === "US") dv.setUint16(i * 2, n, true);
    else if (vr === "SS") dv.setInt16(i * 2, n, true);
    else if (vr === "UL") dv.setUint32(i * 4, n, true);
    else if (vr === "SL") dv.setInt32(i * 4, n, true);
    else if (vr === "FL") dv.setFloat32(i * 4, n, true);
    else if (vr === "FD") dv.setFloat64(i * 8, n, true);
    else if (vr === "OV" || vr === "UV") {
      dv.setUint32(i * 8, n % 2 ** 32, true);
      dv.setUint32(i * 8 + 4, Math.floor(n / 2 ** 32), true);
    } else out[i] = n;
  });
  return out;
}

function pad(bytes: Uint8Array, byte: number): Uint8Array {
  if (bytes.length % 2 === 0) return bytes;
  const out = new Uint8Array(bytes.length + 1);
  out.set(bytes);
  out[bytes.length] = byte;
  return out;
}

function writeElements(out: Out, elements: readonly Element[], explicit: boolean): void {
  for (const [tag, vr, value] of elements) {
    let body: Uint8Array;
    if (vr === "SQ") {
      const inner = new Out();
      for (const item of value as Element[][]) {
        const content = new Out();
        writeElements(content, item, explicit);
        const bytes = content.result();
        inner.tag(0xfffee000);
        inner.u32(bytes.length);
        inner.bytes(bytes);
      }
      body = inner.result();
    } else {
      body = valueBytes(vr, value);
    }
    out.tag(tag);
    if (!explicit) out.u32(body.length);
    else if (LONG.has(vr)) {
      out.bytes(new TextEncoder().encode(vr));
      out.u16(0);
      out.u32(body.length);
    } else {
      out.bytes(new TextEncoder().encode(vr));
      out.u16(body.length);
    }
    out.bytes(body);
  }
}

export function buildDicom(file: DicomFile): Uint8Array {
  const explicit = !file.implicit;
  const meta = new Out();
  writeElements(
    meta,
    [
      [0x00020001, "OB", Uint8Array.of(0, 1)],
      [0x00020002, "UI", "1.2.840.10008.5.1.4.1.1.77.1.6"],
      [0x00020003, "UI", "2.25.1"],
      [0x00020010, "UI", file.transferSyntax],
    ],
    true,
  );
  const metaBytes = meta.result();
  const out = new Out();
  out.bytes(new Uint8Array(128));
  out.bytes(new TextEncoder().encode("DICM"));
  writeElements(out, [[0x00020000, "UL", [metaBytes.length]]], true);
  out.bytes(metaBytes);

  const frames = file.frames ?? [];
  const elements = [...file.elements];
  const fragmentsOf = (frame: Uint8Array): Uint8Array[] => {
    const count = file.fragments ?? 1;
    const size = Math.ceil(frame.length / count / 2) * 2;
    return Array.from({ length: count }, (_, i) => frame.subarray(i * size, (i + 1) * size)).filter(
      (part) => part.length > 0,
    );
  };
  // Where each frame starts after the offset table item: items of 8 bytes plus the even length.
  const starts: number[] = [];
  let at = 0;
  for (const frame of frames) {
    starts.push(at);
    for (const fragment of fragmentsOf(frame)) at += 8 + pad(fragment, 0).length;
  }
  if (file.encapsulated && file.table === "extended") {
    elements.push([0x7fe00001, "OV", starts]);
  }
  writeElements(out, elements, explicit);
  if (frames.length === 0) return out.result();
  out.tag(0x7fe00010);
  if (!file.encapsulated) {
    const data = pad(
      frames.reduce((all, frame) => {
        const joined = new Uint8Array(all.length + frame.length);
        joined.set(all);
        joined.set(frame, all.length);
        return joined;
      }, new Uint8Array(0)),
      0,
    );
    if (explicit) {
      out.bytes(new TextEncoder().encode("OB"));
      out.u16(0);
    }
    out.u32(data.length);
    out.bytes(data);
    return out.result();
  }
  out.bytes(new TextEncoder().encode("OB"));
  out.u16(0);
  out.u32(0xffffffff);
  out.tag(0xfffee000);
  if ((file.table ?? "basic") === "basic") {
    out.u32(starts.length * 4);
    for (const start of starts) out.u32(start);
  } else {
    out.u32(0);
  }
  for (const frame of frames) {
    for (const fragment of fragmentsOf(frame)) {
      const bytes = pad(fragment, 0);
      out.tag(0xfffee000);
      out.u32(bytes.length);
      out.bytes(bytes);
    }
  }
  out.tag(0xfffee0dd);
  out.u32(0);
  return out.result();
}
