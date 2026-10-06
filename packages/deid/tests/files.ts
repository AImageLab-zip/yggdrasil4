import { crc32, deflateRawSync } from "node:zlib";

/** A recognisable identifier planted in every fixture's metadata. */
export const PLANTED = "Doe^John 1970-01-01 MRN-0042";

export const ascii = (text: string) => new TextEncoder().encode(text);

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(parts));
}

/** Whether any of the planted identifier's parts occurs in the bytes. */
export function leaks(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes).toString("latin1");
  return ["Doe", "John", "1970", "MRN"].some((part) => text.includes(part));
}

export const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

/** Gzip with the original file name and a time in the header, as the gzip tool writes it. */
export function gzipNamed(data: Uint8Array, name: string): Uint8Array {
  const header = new Uint8Array([0x1f, 0x8b, 8, 0x08, 0x40, 0x9b, 0x5a, 0x00, 0, 3]);
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(crc32(data), 0);
  trailer.writeUInt32LE(data.length, 4);
  return concat([header, ascii(`${name}\0`), deflateRawSync(data), trailer]);
}

/** FLG of a gzip header: FNAME is 0x08, FCOMMENT 0x10, FEXTRA 0x04. */
export const gzipFlags = (bytes: Uint8Array) => bytes[3] ?? 0;

/** A structurally valid ICC profile: header, one tag (media white point), its data. */
export function iccProfile(): Uint8Array {
  const out = new Uint8Array(164);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length);
  view.setUint32(8, 0x04300000);
  out.set(ascii("mntrRGB XYZ "), 12);
  out.set(ascii("acsp"), 36);
  view.setUint32(128, 1);
  out.set(ascii("wtpt"), 132);
  view.setUint32(136, 144);
  view.setUint32(140, 20);
  out.set(ascii("XYZ "), 144);
  view.setInt32(152, 0xf6d6);
  view.setInt32(156, 0x10000);
  view.setInt32(160, 0xd32d);
  return out;
}
