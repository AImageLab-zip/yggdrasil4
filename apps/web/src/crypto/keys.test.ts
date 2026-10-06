// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { KEYED, lockKeys } from "./keys.ts";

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
});
