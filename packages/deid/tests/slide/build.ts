/**
 * A small TIFF writer for slide fixtures (tests and `make-fixtures.ts`): classic TIFF or BigTIFF,
 * either byte order, images in tiles or strips, chained or as SubIFDs of the first image. Each
 * image's pixel data comes first, then its directory and the directory's values.
 */

export interface Field {
  readonly tag: number;
  /** 2 ASCII, 3 SHORT, 4 LONG, 5 RATIONAL, 7 UNDEFINED, 16 LONG8. */
  readonly type: 2 | 3 | 4 | 5 | 7 | 16;
  /** Numbers (rationals as numerator, denominator pairs), text, or bytes. */
  readonly value: readonly number[] | string | Uint8Array;
}

export interface Picture {
  readonly width: number;
  readonly height: number;
  /** Tile size; strips of `rowsPerStrip` rows when absent. */
  readonly tile?: readonly [number, number];
  readonly rowsPerStrip?: number;
  /** Tiles or strips, row by row. */
  readonly data: readonly Uint8Array[];
  readonly compression: number;
  readonly photometric: number;
  readonly samples?: number;
  readonly description?: string;
  readonly jpegTables?: Uint8Array;
  readonly subfileType?: number;
  readonly fields?: readonly Field[];
  /** Pictures written as this one's SubIFDs (OME-TIFF pyramids). */
  readonly subs?: readonly Picture[];
}

export interface TiffOptions {
  readonly little?: boolean;
  readonly big?: boolean;
}

const SIZES: Record<Field["type"], number> = { 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 16: 8 };

export function buildTiff(pictures: readonly Picture[], options: TiffOptions = {}): Uint8Array {
  const little = options.little ?? true;
  const big = options.big ?? false;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const append = (bytes: Uint8Array) => {
    const at = size;
    chunks.push(bytes);
    size += bytes.length;
    if (size % 2) {
      chunks.push(new Uint8Array(1));
      size += 1;
    }
    return at;
  };
  const header = new Uint8Array(big ? 16 : 8);
  append(header);
  const pointer = big ? 8 : 4;
  /** Patches written once offsets are known: [file offset, value]. */
  const patches: [number, number][] = [];

  const numberBytes = (type: Field["type"], values: readonly number[]) => {
    const out = new Uint8Array(values.length * SIZES[type] * (type === 5 ? 0.5 : 1));
    const dv = new DataView(out.buffer);
    values.forEach((v, i) => {
      if (type === 3) dv.setUint16(i * 2, v, little);
      else if (type === 4 || type === 5) dv.setUint32(i * 4, v, little);
      else if (type === 16) setU64(dv, i * 8, v, little);
      else out[i] = v;
    });
    return out;
  };
  const bytesOf = (field: Field): Uint8Array => {
    if (typeof field.value === "string") {
      return new TextEncoder().encode(`${field.value}\0`);
    }
    if (field.value instanceof Uint8Array) return field.value;
    return numberBytes(field.type, field.value);
  };

  /** Writes a picture (and its SubIFDs), returning its directory's offset. */
  const write = (picture: Picture): number => {
    const offsets = picture.data.map((data) => append(data));
    const subs = (picture.subs ?? []).map(write);
    const offsetType: Field["type"] = big ? 16 : 4;
    const fields: Field[] = [
      ...(picture.subfileType !== undefined
        ? [{ tag: 254, type: 4 as const, value: [picture.subfileType] }]
        : []),
      { tag: 256, type: 4, value: [picture.width] },
      { tag: 257, type: 4, value: [picture.height] },
      { tag: 258, type: 3, value: new Array(picture.samples ?? 3).fill(8) },
      { tag: 259, type: 3, value: [picture.compression] },
      { tag: 262, type: 3, value: [picture.photometric] },
      ...(picture.description !== undefined
        ? [{ tag: 270, type: 2 as const, value: picture.description }]
        : []),
      { tag: 277, type: 3, value: [picture.samples ?? 3] },
      { tag: 284, type: 3, value: [1] },
      ...(picture.tile
        ? [
            { tag: 322, type: 4 as const, value: [picture.tile[0]] },
            { tag: 323, type: 4 as const, value: [picture.tile[1]] },
            { tag: 324, type: offsetType, value: offsets },
            { tag: 325, type: 4 as const, value: picture.data.map((d) => d.length) },
          ]
        : [
            { tag: 273, type: offsetType, value: offsets },
            { tag: 278, type: 4 as const, value: [picture.rowsPerStrip ?? picture.height] },
            { tag: 279, type: 4 as const, value: picture.data.map((d) => d.length) },
          ]),
      ...(subs.length > 0 ? [{ tag: 330, type: offsetType, value: subs }] : []),
      ...(picture.jpegTables ? [{ tag: 347, type: 7 as const, value: picture.jpegTables }] : []),
      ...(picture.fields ?? []),
    ];
    fields.sort((a, b) => a.tag - b.tag);
    const values = fields.map((field) => {
      const bytes = bytesOf(field);
      return { bytes, at: bytes.length > pointer ? append(bytes) : -1 };
    });
    const entrySize = big ? 20 : 12;
    const countSize = big ? 8 : 2;
    const ifd = new Uint8Array(countSize + fields.length * entrySize + pointer);
    const dv = new DataView(ifd.buffer);
    if (big) setU64(dv, 0, fields.length, little);
    else dv.setUint16(0, fields.length, little);
    fields.forEach((field, i) => {
      const e = countSize + i * entrySize;
      const { bytes, at } = values[i] as { bytes: Uint8Array; at: number };
      const unit = SIZES[field.type];
      const count = field.type === 5 ? bytes.length / 8 : bytes.length / unit;
      dv.setUint16(e, field.tag, little);
      dv.setUint16(e + 2, field.type, little);
      if (big) setU64(dv, e + 4, count, little);
      else dv.setUint32(e + 4, count, little);
      const valueAt = e + (big ? 12 : 8);
      if (at < 0) ifd.set(bytes, valueAt);
      else if (big) setU64(dv, valueAt, at, little);
      else dv.setUint32(valueAt, at, little);
    });
    const at = append(ifd);
    return at;
  };

  const directories = pictures.map(write);
  directories.forEach((at, i) => {
    const next = directories[i + 1] ?? 0;
    const count = pictureFieldCount(at);
    patches.push([at + (big ? 8 : 2) + count * (big ? 20 : 12), next]);
  });

  function pictureFieldCount(at: number): number {
    const bytes = locate(at, big ? 8 : 2);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return big ? Number(dv.getBigUint64(0, little)) : dv.getUint16(0, little);
  }
  function locate(at: number, length: number): Uint8Array {
    let start = 0;
    for (const chunk of chunks) {
      if (at >= start && at + length <= start + chunk.length) {
        return chunk.subarray(at - start, at - start + length);
      }
      start += chunk.length;
    }
    throw new Error(`no chunk holds ${at}`);
  }

  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  const dv = new DataView(out.buffer);
  out.set(little ? [0x49, 0x49] : [0x4d, 0x4d], 0);
  dv.setUint16(2, big ? 43 : 42, little);
  if (big) {
    dv.setUint16(4, 8, little);
    dv.setUint16(6, 0, little);
    setU64(dv, 8, directories[0] ?? 0, little);
  } else dv.setUint32(4, directories[0] ?? 0, little);
  for (const [where, value] of patches) {
    if (big) setU64(dv, where, value, little);
    else dv.setUint32(where, value, little);
  }
  return out;
}

function setU64(dv: DataView, at: number, value: number, little: boolean): void {
  dv.setBigUint64(at, BigInt(value), little);
}
