// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import {
  BEFORE_LOCK_MS,
  beforeLock,
  KEYED,
  lockKeys,
  mayAutoUnlock,
  onLock,
  setKeyStatus,
} from "./keys.ts";

const SECRET = "words a person typed, which the page held for a moment";

function cached(queryClient: QueryClient): string {
  return JSON.stringify([
    queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
    queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
  ]);
}

describe("locking", () => {
  it("leaves no mutation variables in the cache", async () => {
    // L9: an unlock kept what was typed for it as mutation variables or data.
    const queryClient = new QueryClient();
    const unlock = queryClient.getMutationCache().build(queryClient, {
      mutationFn: async (method: { kind: string; code: string }) => ({ method }),
    });
    await unlock.execute({ kind: "typed", code: SECRET });
    queryClient.setQueryData([...KEYED, "text"], "decrypted");
    expect(cached(queryClient)).toContain(SECRET);

    await lockKeys(queryClient, "manual");

    expect(cached(queryClient)).not.toContain(SECRET);
    expect(cached(queryClient)).not.toContain("decrypted");
    expect(queryClient.getMutationCache().getAll()).toEqual([]);
  });

  it("waits for work kept before the lock, then locks; a stuck listener does not hold it", async () => {
    const queryClient = new QueryClient();
    const order: string[] = [];
    const stopBefore = beforeLock(async (reason) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push(`kept ${reason}`);
    });
    const stopLock = onLock((reason) => order.push(`locked ${reason}`));
    await lockKeys(queryClient, "sign-out");
    expect(order).toEqual(["kept sign-out", "locked sign-out"]);

    vi.useFakeTimers();
    try {
      const stuck = beforeLock(() => new Promise(() => {}));
      const locked = lockKeys(queryClient, "manual");
      await vi.advanceTimersByTimeAsync(BEFORE_LOCK_MS);
      await locked;
      expect(order.at(-1)).toBe("locked manual");
      stuck();
    } finally {
      vi.useRealTimers();
      stopBefore();
      stopLock();
    }
  });
});

describe("a manual lock", () => {
  it("is remembered for the browser until the person unlocks or signs out", async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
    const queryClient = new QueryClient();
    await lockKeys(queryClient, "manual");
    // What a reload or a new tab reads.
    expect(stored.get("ygg-locked")).toBe("1");
    expect(mayAutoUnlock()).toBe(false);

    setKeyStatus(queryClient, {
      unlocked: true,
      userId: "u",
      x25519: new Uint8Array(32),
      ed25519: new Uint8Array(32),
    });
    expect(stored.has("ygg-locked")).toBe(false);

    await lockKeys(queryClient, "manual");
    await lockKeys(queryClient, "sign-out");
    expect(stored.has("ygg-locked")).toBe(false);
    vi.unstubAllGlobals();
  });
});
