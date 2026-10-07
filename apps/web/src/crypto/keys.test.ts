// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { BEFORE_LOCK_MS, beforeLock, KEYED, lockKeys, onLock } from "./keys.ts";

const CODE = "abandon ability able about above absent absorb abstract absurd abuse access accident";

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
  it("leaves no recovery code in the mutation cache", async () => {
    // L9: an unlock (or a new recovery code) kept the code as mutation variables or data.
    const queryClient = new QueryClient();
    const unlock = queryClient.getMutationCache().build(queryClient, {
      mutationFn: async (method: { kind: string; code: string }) => ({ method }),
    });
    await unlock.execute({ kind: "recovery", code: CODE });
    queryClient.setQueryData([...KEYED, "text"], "decrypted");
    expect(cached(queryClient)).toContain(CODE);

    await lockKeys(queryClient, "manual");

    expect(cached(queryClient)).not.toContain(CODE);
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
