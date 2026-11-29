import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client.ts";
import { markJobsSeen, unseenFailure } from "./api.ts";

const PROJECT = "01928c4e-0000-7000-8000-0000000000aa";
const JOB = "01928c4e-0000-7000-8000-0000000000bb";

afterEach(() => vi.restoreAllMocks());

function answers(...pages: { marked: number; more: boolean }[]) {
  const post = vi.spyOn(api, "POST");
  for (const page of pages) {
    post.mockResolvedValueOnce({
      data: page,
      error: undefined,
      response: new Response(null, { status: 200 }),
    } as never);
  }
  return post;
}

describe("failed jobs marked seen", () => {
  it("offers only failures nobody marked seen", () => {
    expect(unseenFailure({ status: "failed", seenAt: null })).toBe(true);
    expect(unseenFailure({ status: "expired", seenAt: null })).toBe(true);
    expect(unseenFailure({ status: "failed", seenAt: "2026-11-29T10:00:00Z" })).toBe(false);
    expect(unseenFailure({ status: "cancelled", seenAt: null })).toBe(false);
    expect(unseenFailure({ status: "succeeded", seenAt: null })).toBe(false);
  });

  it("marks the chosen jobs, and refetches the warnings at once", async () => {
    const post = answers({ marked: 1, more: false });
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    expect(await markJobsSeen(queryClient, PROJECT, [JOB])).toBe(1);
    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.calls[0]?.[1]).toMatchObject({ body: { jobIds: [JOB] } });
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([
        ["projects", PROJECT, "jobs"],
        ["me", "needs"],
        ["admin", "projects"],
      ]),
    );
  });

  it("asks again for all while the server says more are left", async () => {
    const post = answers({ marked: 1000, more: true }, { marked: 3, more: false });
    expect(await markJobsSeen(new QueryClient(), PROJECT, "all")).toBe(1003);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1]?.[1]).toMatchObject({ body: { allFailed: true } });
  });
});
