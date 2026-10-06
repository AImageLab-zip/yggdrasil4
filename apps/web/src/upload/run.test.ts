// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { UploadSource } from "./client.ts";
import { UploadRun } from "./run.ts";

const source = (id: string) => ({ slot: { id, size: 10 } }) as unknown as UploadSource;

describe("UploadRun", () => {
  it("drops its plaintext on Lock and keeps what resuming needs", () => {
    const run = new UploadRun();
    const patient = run.id("patient:file:MRN-1");
    run.written.add("patient:file:MRN-1");
    run.complete.add("s#0");
    run.assetIds.set("s#0", "done");
    run.assetMetas.set("s#0", { id: "done", meta: { kind: "asset" } as never });
    run.assetIds.set("s#1", "in-flight");
    run.assetMetas.set("s#1", { id: "in-flight", meta: { kind: "asset" } as never });
    run.batches.set("s", { indices: [1], sources: [source("in-flight")] });
    run.parts.set("in-flight", new Set([1, 2]));
    run.parts.set("done", new Set([1]));

    run.dropPlaintext();

    expect(run.batches.size).toBe(0);
    expect(run.assetMetas.size).toBe(0);
    expect([...run.abandoned]).toEqual(["in-flight"]);
    expect(run.parts.has("in-flight")).toBe(false);
    expect(run.parts.has("done")).toBe(true);
    expect(run.assetIds.get("s#0")).toBe("done");
    expect(run.id("patient:file:MRN-1")).toBe(patient);
    expect(run.written.has("patient:file:MRN-1")).toBe(true);
    expect(run.complete.has("s#0")).toBe(true);
  });
});
