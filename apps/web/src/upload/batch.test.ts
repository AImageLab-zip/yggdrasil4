import { afterEach, describe, expect, test, vi } from "vitest";
import { batchedMap } from "./batch.ts";

afterEach(() => vi.useRealTimers());

describe("batchedMap", () => {
  test("applies the updates of a window together, and the rest on flush", () => {
    vi.useFakeTimers();
    let state: ReadonlyMap<string, number> = new Map([["a", 0]]);
    let applied = 0;
    const map = batchedMap<string, number>((update) => {
      applied += 1;
      state = update(state);
    }, 100);
    map.set("a", 1);
    map.set("b", 2);
    expect(applied).toBe(0);
    vi.advanceTimersByTime(100);
    expect(applied).toBe(1);
    expect([...state]).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
    map.set("c", 3);
    map.flush();
    expect(applied).toBe(2);
    expect(state.get("c")).toBe(3);
    map.flush();
    expect(applied).toBe(2);
  });
});
