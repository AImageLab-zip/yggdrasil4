import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BasicsAutosave, type BasicsBackend, type BasicsField, basicsDraftId } from "./basics.ts";

const TIMING = { localMs: 10, serverMs: 100, retryMs: 1000, maxRetryMs: 4000 };

class Fake implements BasicsBackend {
  local: string | null = null;
  saved: [BasicsField, string][] = [];
  failure: "offline" | "refused" | null = null;
  async loadLocal() {
    return this.local;
  }
  async saveLocal(text: string) {
    this.local = text;
  }
  async deleteLocal() {
    this.local = null;
  }
  async save(field: BasicsField, value: string) {
    if (this.failure) throw new Error(this.failure);
    this.saved.push([field, value]);
    return field === "protocol" ? `id-${this.saved.length}` : value;
  }
  retryable = (error: unknown) => (error as Error).message === "offline";
  code = (error: unknown) => (error as Error).message;
}

let fake: Fake;
beforeEach(() => {
  vi.useFakeTimers();
  fake = new Fake();
});
afterEach(() => vi.useRealTimers());

describe("the Basics step's autosave", () => {
  it("keeps typed text on the device, then saves it to the server and forgets the draft", async () => {
    const store = new BasicsAutosave(fake, TIMING);
    await store.ready;
    store.init("summary", "old", "old");
    store.change("summary", "new summary");
    expect(store.unkept()).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(JSON.parse(fake.local ?? "")).toEqual({
      format: 1,
      fields: { summary: { value: "new summary", base: "old" } },
    });
    await vi.advanceTimersByTimeAsync(120);
    expect(fake.saved).toEqual([["summary", "new summary"]]);
    expect(store.getSnapshot().get("summary")).toMatchObject({ dirty: false, base: "new summary" });
    expect(fake.local).toBeNull();
  });

  it("restores a draft made on the server's current value and saves it; drops one the server moved past", async () => {
    fake.local = JSON.stringify({
      format: 1,
      fields: {
        protocol: { value: "kept protocol", base: "p1" },
        summary: { value: "stale", base: "older summary" },
      },
    });
    const store = new BasicsAutosave(fake, TIMING);
    // Values given before the draft is read wait for it.
    store.init("protocol", "server protocol", "p1");
    await store.ready;
    store.init("summary", "server summary", "server summary");
    expect(store.getSnapshot().get("protocol")).toMatchObject({
      value: "kept protocol",
      dirty: true,
    });
    expect(store.getSnapshot().get("summary")).toMatchObject({
      value: "server summary",
      dirty: false,
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(fake.saved).toEqual([["protocol", "kept protocol"]]);
    expect(fake.local).toBeNull();
  });

  it("does not save an empty title, and retries a save that may succeed", async () => {
    const store = new BasicsAutosave(fake, TIMING);
    await store.ready;
    store.init("title", "T", "T");
    store.change("title", " ");
    await vi.advanceTimersByTimeAsync(150);
    expect(store.getSnapshot().get("title")?.error).toBe("title-required");
    expect(fake.saved).toEqual([]);
    fake.failure = "offline";
    store.change("title", "New title");
    await vi.advanceTimersByTimeAsync(150);
    expect(store.getSnapshot().get("title")?.error).toBe("offline");
    fake.failure = null;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.saved).toEqual([["title", "New title"]]);
  });

  it("keeps everything on the device before the keys lock", async () => {
    const store = new BasicsAutosave(fake, TIMING);
    await store.ready;
    store.init("notes", "", "");
    store.change("notes", "typed");
    expect(await store.keepLocal()).toBe(true);
    store.close();
    expect(JSON.parse(fake.local ?? "").fields.notes.value).toBe("typed");
  });

  it("derives a v7 ID for the draft store from the project's", () => {
    const id = basicsDraftId("0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d77");
    expect(id).toMatch(/^0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d[0-9a-f]{2}$/);
    expect(id).not.toBe("0192f0c4-7d1e-7a51-9b3e-5c2a1f0e8d77");
  });
});
