/**
 * The plaintext of a labelmap draft (specs/ygg1 §10.5; the client's own format, never sent):
 * `u32be(n) ‖ header ‖ mask`, where `header` is `n` bytes of UTF-8 JSON and `mask` the gzipped
 * NIfTI-1 file an upload would send.
 */
import type { Target } from "./api.ts";

export interface LabelmapDraftHeader {
  readonly task: string;
  readonly target: Target;
  /**
   * The server masks the strokes were painted on: the copy's saved mask (null for none) and the
   * one being uploaded when the draft was written. The draft applies on top of either.
   */
  readonly bases: readonly (string | null)[];
  readonly savedAt: string;
  readonly derivedFrom?: readonly string[];
  /** The video frame of a frame's mask. */
  readonly frame?: number;
  /** 2: a mask of a second reading of a hidden repeat item. */
  readonly reading?: 2;
}

const VERSION = 1;

export function encodeLabelmapDraft(
  header: LabelmapDraftHeader,
  mask: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const text = new TextEncoder().encode(JSON.stringify({ v: VERSION, ...header }));
  const out = new Uint8Array(4 + text.length + mask.length);
  new DataView(out.buffer).setUint32(0, text.length);
  out.set(text, 4);
  out.set(mask, 4 + text.length);
  return out;
}

export function decodeLabelmapDraft(
  bytes: Uint8Array,
): { header: LabelmapDraftHeader; mask: Uint8Array<ArrayBuffer> } | null {
  if (bytes.length < 4) return null;
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  if (4 + length > bytes.length) return null;
  try {
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(4, 4 + length)),
    ) as Record<string, unknown>;
    const target = value.target as Target | undefined;
    const bases = value.bases;
    const derivedFrom = value.derivedFrom;
    if (
      value.v !== VERSION ||
      typeof value.task !== "string" ||
      typeof target?.id !== "string" ||
      typeof target.kind !== "string" ||
      !Array.isArray(bases) ||
      !bases.every((base) => base === null || typeof base === "string") ||
      typeof value.savedAt !== "string"
    ) {
      return null;
    }
    return {
      header: {
        task: value.task,
        target: { kind: target.kind, id: target.id },
        bases: bases as (string | null)[],
        savedAt: value.savedAt,
        ...(Number.isSafeInteger(value.frame) &&
          (value.frame as number) >= 0 && { frame: value.frame as number }),
        ...(value.reading === 2 && { reading: 2 as const }),
        ...(Array.isArray(derivedFrom) &&
          derivedFrom.every((item) => typeof item === "string") && {
            derivedFrom: derivedFrom as string[],
          }),
      },
      mask: bytes.slice(4 + length),
    };
  } catch {
    return null;
  }
}
