import { describe, expect, test } from "vitest";
import { decodeMask, decodeMessage, decodeRuns, encodeMessage, encodeRuns } from "./session.ts";

const runs = (...counts: number[]) => {
  const out = new Uint8Array(4 * counts.length);
  const view = new DataView(out.buffer);
  for (const [n, count] of counts.entries()) view.setUint32(4 * n, count);
  return out;
};

describe("session messages (specs/processor/api-v1.md §6.3)", () => {
  test("a message is its header's length, the header and the body", () => {
    const data = encodeMessage({
      header: { type: "prompt", id: 1 },
      body: Uint8Array.of(7, 8),
    });
    const header = new TextEncoder().encode('{"type":"prompt","id":1}');
    expect(new DataView(data.buffer).getUint32(0)).toBe(header.length);
    const decoded = decodeMessage(data);
    expect(decoded.header).toEqual({ type: "prompt", id: 1 });
    expect([...decoded.body]).toEqual([7, 8]);
  });

  test("malformed messages are refused", () => {
    for (const bad of [
      new Uint8Array(),
      Uint8Array.of(0, 0, 0, 9, 123, 125),
      encodeMessage({ header: { type: "x" }, body: new Uint8Array() }).map((b, n) =>
        n === 4 ? 91 : b,
      ),
    ]) {
      expect(() => decodeMessage(bad)).toThrow();
    }
    const noType = new TextEncoder().encode('{"id":1}');
    const data = new Uint8Array(4 + noType.length);
    new DataView(data.buffer).setUint32(0, noType.length);
    data.set(noType, 4);
    expect(() => decodeMessage(data)).toThrow();
  });

  test("masks are run lengths from background", () => {
    expect([...decodeMask(runs(2, 3, 1, 1, 2), 3, 3)]).toEqual([0, 0, 1, 1, 1, 0, 1, 0, 0]);
    expect([...decodeMask(runs(0, 1, 1), 2, 1)]).toEqual([1, 0]);
    expect(() => decodeMask(runs(5), 2, 2)).toThrow();
    expect(() => decodeMask(runs(3), 2, 2)).toThrow();
    expect(() => decodeMask(Uint8Array.of(1, 2), 2, 2)).toThrow();
  });

  test("run lengths encode what they decode, from background", () => {
    expect(encodeRuns(Uint8Array.of(0, 0, 5, 5, 0))).toEqual(runs(2, 2, 1));
    expect(encodeRuns(Uint8Array.of(1, 0))).toEqual(runs(0, 1, 1));
    expect(encodeRuns(new Uint8Array(3))).toEqual(runs(3));
    const mask = Uint8Array.of(0, 1, 1, 0, 1, 1, 1, 0, 0);
    expect(decodeRuns(encodeRuns(mask), mask.length)).toEqual(mask);
  });
});
