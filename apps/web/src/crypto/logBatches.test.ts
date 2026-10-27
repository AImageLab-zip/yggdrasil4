// @vitest-environment node
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { logBatches } from "./logBatches.ts";

const USER = "0190f8a6-0000-7000-8000-000000000001";
const PROJECT = "0190f8a6-1000-7000-8000-000000000001";
const OTHER = "0190f8a6-1000-7000-8000-000000000002";

const batch = (id: string, epoch = 1) => ({
  id,
  session: "0190f8a6-2000-7000-8000-000000000001",
  seq: 0,
  epoch,
  sealed: new Uint8Array([1, 2, epoch]),
});

describe("logBatches", () => {
  it("keeps sealed batches per account and project, oldest first, until removed", async () => {
    const mine = logBatches(USER, PROJECT);
    await mine.keep(batch("0190f8a6-3000-7000-8000-000000000002"));
    await mine.keep(batch("0190f8a6-3000-7000-8000-000000000001"));
    await logBatches(USER, OTHER).keep(batch("0190f8a6-3000-7000-8000-000000000003"));
    await logBatches(OTHER, PROJECT).keep(batch("0190f8a6-3000-7000-8000-000000000004"));
    // The same batch sealed again (a new epoch) replaces it.
    await mine.keep(batch("0190f8a6-3000-7000-8000-000000000002", 2));
    const kept = await mine.readAll();
    expect(kept.map((entry) => [entry.id.slice(-1), entry.epoch, [...entry.sealed]])).toEqual([
      ["1", 1, [1, 2, 1]],
      ["2", 2, [1, 2, 2]],
    ]);
    await mine.remove("0190f8a6-3000-7000-8000-000000000001");
    expect((await mine.readAll()).map((entry) => entry.id.slice(-1))).toEqual(["2"]);
    expect(await logBatches(USER, OTHER).readAll()).toHaveLength(1);
  });
});
