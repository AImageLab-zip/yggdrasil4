// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { retryWithBackoff } from "./retry.ts";

describe("retrying with backoff", () => {
  it("tries again after doubling waits, and gives the last error up", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
    };
    let calls = 0;
    const flaky = async () => {
      calls++;
      if (calls < 3) throw new Error(`try ${calls}`);
      return "loaded";
    };
    await expect(retryWithBackoff(flaky, { sleep, baseMs: 100 })).resolves.toBe("loaded");
    expect(waits).toEqual([100, 200]);

    const never = vi.fn(async () => {
      throw new Error("down");
    });
    await expect(retryWithBackoff(never, { sleep, attempts: 3 })).rejects.toThrow("down");
    expect(never).toHaveBeenCalledTimes(3);
  });

  it("throws at once what is not worth another try", async () => {
    const onRetry = vi.fn();
    const load = vi.fn(async () => {
      throw new Error("refused");
    });
    await expect(
      retryWithBackoff(load, { retryable: () => false, onRetry, sleep: async () => {} }),
    ).rejects.toThrow("refused");
    expect(load).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });
});

/**
 * A worker whose module fails to load the first `failures` times (as `net::ERR_NETWORK_CHANGED`
 * does), then answers every call with `{ unlocked: false }`.
 */
function fakeWorkers(failures: number, silent = 0) {
  const started: FakeWorker[] = [];
  class FakeWorker extends EventTarget {
    readonly fails = started.length < failures;
    readonly silent = started.length < silent;
    terminated = false;
    constructor() {
      super();
      started.push(this);
    }
    postMessage(request: { id: number }) {
      setTimeout(() => {
        if (this.silent) return;
        if (this.fails) this.dispatchEvent(new Event("error"));
        else {
          const data = { id: request.id, ok: true, value: { unlocked: false } };
          this.dispatchEvent(new MessageEvent("message", { data }));
        }
      }, 0);
    }
    terminate() {
      this.terminated = true;
    }
  }
  return { FakeWorker, started };
}

describe("the crypto worker's start", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.resetModules();
  });

  it("starts a worker whose module failed to load again, with backoff", async () => {
    vi.useFakeTimers();
    const { FakeWorker, started } = fakeWorkers(2);
    vi.stubGlobal("Worker", FakeWorker);
    const { keyStatusQuery } = await import("./keys.ts");
    const status = new QueryClient().fetchQuery(keyStatusQuery);
    await vi.advanceTimersByTimeAsync(500 + 1000 + 10);
    await expect(status).resolves.toEqual({ unlocked: false });
    expect(started).toHaveLength(3);
    // The dead workers were ended; the one that answered stays.
    expect(started.map((worker) => worker.terminated)).toEqual([true, true, false]);
  });

  it("starts again a worker that never answers, as when a failed import fires no error", async () => {
    vi.useFakeTimers();
    const { FakeWorker, started } = fakeWorkers(0, 1);
    vi.stubGlobal("Worker", FakeWorker);
    const { keyStatusQuery } = await import("./keys.ts");
    const status = new QueryClient().fetchQuery(keyStatusQuery);
    await vi.advanceTimersByTimeAsync(4000 + 500 + 10);
    await expect(status).resolves.toEqual({ unlocked: false });
    expect(started.map((worker) => worker.terminated)).toEqual([true, false]);
  });

  it("gives up after a few tries, and starts again when asked", async () => {
    vi.useFakeTimers();
    const { FakeWorker, started } = fakeWorkers(4);
    vi.stubGlobal("Worker", FakeWorker);
    const { keyStatusQuery } = await import("./keys.ts");
    const queryClient = new QueryClient();
    const status = queryClient.fetchQuery(keyStatusQuery);
    const failed = expect(status).rejects.toMatchObject({ code: "worker-failed" });
    await vi.advanceTimersByTimeAsync(500 + 1000 + 2000 + 10);
    await failed;
    expect(started).toHaveLength(4);
    // "Try again": a new worker, which loads this time.
    const again = queryClient.fetchQuery(keyStatusQuery);
    await vi.advanceTimersByTimeAsync(10);
    await expect(again).resolves.toEqual({ unlocked: false });
    expect(started).toHaveLength(5);
  });
});
