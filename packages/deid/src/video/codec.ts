// WebCodecs codec strings (https://www.w3.org/TR/webcodecs-codec-registry/) from the codec
// configuration records that MP4 sample entries and Matroska CodecPrivate carry.
import { invalid } from "./source.ts";

const hex2 = (value: number) => value.toString(16).padStart(2, "0");
const dec2 = (value: number) => String(value).padStart(2, "0");

/** `avc1.PPCCLL` from an AVCDecoderConfigurationRecord (ISO/IEC 14496-15 §5.3.3). */
export function avcCodec(record: Uint8Array, prefix = "avc1"): string {
  if (record.length < 7 || record[0] !== 1) throw invalid("a malformed avcC record");
  return `${prefix}.${hex2(record[1] ?? 0)}${hex2(record[2] ?? 0)}${hex2(record[3] ?? 0)}`;
}

/** The HEVC codec string from an HEVCDecoderConfigurationRecord (ISO/IEC 14496-15 Annex E). */
export function hevcCodec(record: Uint8Array, prefix = "hvc1"): string {
  if (record.length < 23 || record[0] !== 1) throw invalid("a malformed hvcC record");
  const first = record[1] ?? 0;
  const space = first >> 6;
  const tier = (first >> 5) & 1;
  const profile = first & 0x1f;
  let compatibility = 0;
  for (let i = 0; i < 4; i++) compatibility = compatibility * 256 + (record[2 + i] ?? 0);
  // The 32 compatibility flags in reverse bit order.
  let reversed = 0;
  for (let bit = 0; bit < 32; bit++) {
    if (Math.floor(compatibility / 2 ** bit) % 2 === 1) reversed += 2 ** (31 - bit);
  }
  const constraints = Array.from(record.subarray(6, 12));
  while (constraints.length > 0 && constraints.at(-1) === 0) constraints.pop();
  const parts = [
    prefix,
    `${space === 0 ? "" : String.fromCharCode(64 + space)}${profile}`,
    reversed.toString(16),
    `${tier ? "H" : "L"}${record[12] ?? 0}`,
    ...constraints.map((byte) => byte.toString(16)),
  ];
  return parts.join(".");
}

/** `vp09.PP.LL.DD` from a VPCodecConfigurationRecord (`vpcC`, version 1). */
export function vp9CodecFromRecord(box: Uint8Array): string {
  // A full box: version and flags, then profile, level, bit depth (high nibble).
  if (box.length < 8) throw invalid("a malformed vpcC record");
  return `vp09.${dec2(box[4] ?? 0)}.${dec2(box[5] ?? 10)}.${dec2((box[6] ?? 0x80) >> 4)}`;
}

/**
 * `vp09.PP.10.DD` from the first frame of a VP9 stream (its uncompressed header): the profile
 * and, for profiles 2 and 3, the bit depth. The level is not in the bitstream; level 1 is what
 * decoders accept for any stream they can decode.
 */
export function vp9CodecFromFrame(frame: Uint8Array): string {
  const first = frame[0] ?? 0;
  if (first >> 6 !== 2) throw invalid("not a VP9 frame");
  const profile = (((first >> 4) & 1) << 1) | ((first >> 5) & 1);
  return `vp09.${dec2(profile)}.10.${profile >= 2 ? "10" : "08"}`;
}

/** `av01.P.LLT.DD` from an AV1CodecConfigurationRecord (`av1C`). */
export function av1Codec(record: Uint8Array): string {
  if (record.length < 4 || ((record[0] ?? 0) & 0x80) === 0)
    throw invalid("a malformed av1C record");
  const profile = (record[1] ?? 0) >> 5;
  const level = (record[1] ?? 0) & 0x1f;
  const flags = record[2] ?? 0;
  const tier = flags >> 7;
  const high = (flags >> 6) & 1;
  const twelve = (flags >> 5) & 1;
  const depth = high ? (twelve ? 12 : 10) : 8;
  return `av01.${profile}.${dec2(level)}${tier ? "H" : "M"}.${dec2(depth)}`;
}
