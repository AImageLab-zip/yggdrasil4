import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, test, vi } from "vitest";
import { followSessionHint, meQuery, SESSION_HINT } from "./session.ts";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("the session hint", () => {
  test("a browser signed out last time asks nothing", async () => {
    localStorage.setItem(SESSION_HINT, "out");
    const fetch = vi.spyOn(globalThis, "fetch");
    const queryClient = new QueryClient();
    expect(await queryClient.fetchQuery(meQuery)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  test("follows the account as sign-in and sign-out set it", () => {
    const queryClient = new QueryClient();
    const stop = followSessionHint(queryClient);
    queryClient.setQueryData(meQuery.queryKey, { id: "u" } as never);
    expect(localStorage.getItem(SESSION_HINT)).toBe("in");
    queryClient.setQueryData(meQuery.queryKey, null);
    expect(localStorage.getItem(SESSION_HINT)).toBe("out");
    stop();
  });
});
