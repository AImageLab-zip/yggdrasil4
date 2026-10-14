import { isTransient, TransferError, withRetry } from "@yggdrasil/upload/retry";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client.ts";

const problem = (status: number) =>
  new ApiError(new Response(null, { status }), { type: "urn:ygg:problem:x", title: "x" });

describe("withRetry", () => {
  it("retries network failures, throttling and server errors", async () => {
    const failures: unknown[] = [
      new TypeError("offline"),
      problem(503),
      new TransferError(500, ""),
    ];
    let calls = 0;
    const result = await withRetry(
      async () => {
        const failure = failures[calls++];
        if (failure) throw failure;
        return "ok";
      },
      { delayMs: 1 },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(4);
  });

  it("gives up on refusals at once and on transient failures after the last attempt", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw problem(409);
        },
        { delayMs: 1 },
      ),
    ).rejects.toBeInstanceOf(ApiError);
    expect(calls).toBe(1);
    calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new TransferError(502, "");
        },
        { delayMs: 1, attempts: 3 },
      ),
    ).rejects.toBeInstanceOf(TransferError);
    expect(calls).toBe(3);
  });

  it("stops waiting when aborted", async () => {
    const controller = new AbortController();
    const run = withRetry(
      async () => {
        throw new TypeError("offline");
      },
      { signal: controller.signal, delayMs: 60_000 },
    );
    controller.abort();
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(isTransient(new DOMException("stop", "AbortError"))).toBe(false);
    expect(isTransient(problem(429))).toBe(true);
    expect(isTransient(problem(422))).toBe(false);
  });
});
