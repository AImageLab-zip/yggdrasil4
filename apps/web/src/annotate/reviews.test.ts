import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.ts";
import { decodeReview, type QueuedVerdict, type ReviewBackend, ReviewDrafts } from "./reviews.ts";

const TIMING = { localMs: 10, retryMs: 1000, maxRetryMs: 4000 };

function apiError(status: number, slug: string): ApiError {
  return new ApiError(new Response(null, { status }), {
    type: `urn:ygg:problem:${slug}`,
    title: slug,
    status,
  });
}

class Fake implements ReviewBackend {
  local = new Map<string, string>();
  sent: { id: string; queued: QueuedVerdict; reason: string }[] = [];
  failure: unknown = null;
  async send(id: string, queued: QueuedVerdict, reason: string) {
    if (this.failure) throw this.failure;
    this.sent.push({ id, queued, reason });
  }
  async saveLocal(id: string, text: string) {
    this.local.set(id, text);
  }
  async loadLocal() {
    return [...this.local].map(([annotationId, text]) => ({ annotationId, text }));
  }
  async deleteLocal(id: string) {
    this.local.delete(id);
  }
}

let fake: Fake;

beforeEach(() => {
  vi.useFakeTimers();
  fake = new Fake();
});

afterEach(() => vi.useRealTimers());

describe("review drafts", () => {
  it("keeps a typed reason on the device, and a new store (a reload) has it again", async () => {
    const reviews = new ReviewDrafts(fake, TIMING);
    await reviews.ready;
    reviews.setReason("a", "too blurry");
    expect(reviews.unkept()).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(decodeReview(fake.local.get("a") ?? "")).toEqual({ reason: "too blurry" });
    const again = new ReviewDrafts(fake, TIMING);
    await again.ready;
    expect(again.get("a")?.reason).toBe("too blurry");
  });

  it("sends a confirmed verdict with its reason and forgets the draft", async () => {
    const reviews = new ReviewDrafts(fake, TIMING);
    await reviews.ready;
    const sent = vi.fn();
    reviews.onSent = sent;
    reviews.setReason("a", " wrong label ");
    expect(await reviews.confirm("a", "rejected", 2)).toBe("sent");
    expect(fake.sent).toEqual([
      { id: "a", queued: { verdict: "rejected", revision: 2 }, reason: "wrong label" },
    ]);
    expect(fake.local.size).toBe(0);
    expect(sent).toHaveBeenCalledWith("a");
  });

  it("queues a verdict that cannot be sent, retries it, and sends it after a reload", async () => {
    const reviews = new ReviewDrafts(fake, TIMING);
    await reviews.ready;
    fake.failure = new TypeError("Failed to fetch");
    expect(await reviews.confirm("a", "accepted", 1)).toBe("queued");
    expect(reviews.get("a")).toMatchObject({ queued: { verdict: "accepted" }, error: "offline" });
    expect(decodeReview(fake.local.get("a") ?? "")?.queued).toEqual({
      verdict: "accepted",
      revision: 1,
    });
    reviews.close();
    // A reload or a new sign-in: the verdict on the device goes out once the store is back.
    fake.failure = null;
    const again = new ReviewDrafts(fake, TIMING);
    await again.ready;
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.sent).toHaveLength(1);
    expect(fake.local.size).toBe(0);
  });

  it("retries with back-off, and at once when the connection comes back", async () => {
    const reviews = new ReviewDrafts(fake, TIMING);
    await reviews.ready;
    fake.failure = apiError(503, "unavailable");
    await reviews.confirm("a", "accepted", 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.sent).toHaveLength(0);
    fake.failure = null;
    reviews.retryNow();
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.sent).toHaveLength(1);
  });

  it("drops a refused verdict from the queue and keeps the reason", async () => {
    const reviews = new ReviewDrafts(fake, TIMING);
    await reviews.ready;
    reviews.setReason("a", "keep me");
    fake.failure = apiError(409, "revision-conflict");
    await expect(reviews.confirm("a", "rejected", 1)).rejects.toBeInstanceOf(ApiError);
    expect(reviews.get("a")).toMatchObject({
      reason: "keep me",
      refused: true,
      error: "revision-conflict",
    });
    expect(reviews.get("a")?.queued).toBeUndefined();
    expect(decodeReview(fake.local.get("a") ?? "")).toEqual({ reason: "keep me" });
  });

  it("lists drafts that do not open, and forgets one on request", async () => {
    fake.loadLocal = async () => [{ annotationId: "x", error: "no-epoch-key" }] as never;
    const reviews = new ReviewDrafts(fake, TIMING);
    await reviews.ready;
    expect(reviews.unreadable).toEqual([{ annotationId: "x", error: "no-epoch-key" }]);
    await reviews.discardUnreadable("x");
    expect(reviews.unreadable).toEqual([]);
  });
});
