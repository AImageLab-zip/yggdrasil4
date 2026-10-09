// @vitest-environment node
import { describe, expect, it } from "vitest";
import { decodeKept, encodeKept, keptUploadId, keptUploadSaver } from "./resume.ts";
import { UploadRun } from "./run.ts";

const PROJECT = "01890a5d-ac96-774b-bcce-b302099a8057";

describe("kept uploads", () => {
  it("live under an ID of their own, derived from the project's", () => {
    const id = keptUploadId(PROJECT);
    expect(id).not.toBe(PROJECT);
    expect(id.slice(0, 34)).toBe(PROJECT.slice(0, 34));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("read back the site, plan, mapping and run", () => {
    const run = new UploadRun();
    const series = run.id("series:s");
    run.complete.add("s#uid:1");
    const text = encodeKept({
      siteId: "site",
      patients: [
        {
          key: "file:MRN-1",
          sourceId: "MRN-1",
          pseudonym: "P-1",
          form: {},
          formEdited: false,
          studies: [],
        },
      ],
      mapping: new Map([["MRN-1", "P-1"]]),
      run,
    });
    const kept = decodeKept(text);
    expect(kept?.siteId).toBe("site");
    expect(kept?.patients[0]?.pseudonym).toBe("P-1");
    expect([...(kept?.mapping ?? [])]).toEqual([["MRN-1", "P-1"]]);
    expect(kept?.run.id("series:s")).toBe(series);
    expect(kept?.run.complete.has("s#uid:1")).toBe(true);
    expect(decodeKept(null)).toBeUndefined();
    expect(decodeKept("{")).toBeUndefined();
    expect(decodeKept(JSON.stringify({ v: 2 }))).toBeUndefined();
  });

  it("save one write at a time, the last state winning, until stopped", async () => {
    let state = 0;
    const writes: number[] = [];
    let release: () => void = () => {};
    const write = async (_id: string, text: string) => {
      writes.push(JSON.parse(text).patients.length);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    const saver = keptUploadSaver(
      PROJECT,
      () => ({
        siteId: undefined,
        patients: Array.from({ length: state }, () => ({}) as never),
        mapping: new Map(),
        run: new UploadRun(),
      }),
      write,
    );
    state = 1;
    const first = saver.save();
    state = 2;
    const second = saver.save();
    state = 3;
    const third = saver.save();
    expect(second).toBe(third);
    await Promise.resolve();
    expect(writes).toEqual([1]);
    release();
    await first;
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The queued saves share one write, of the state as it is when it starts.
    expect(writes).toEqual([1, 3]);
    release();
    await third;
    const stopping = saver.stop();
    await saver.save();
    await stopping;
    expect(writes).toEqual([1, 3]);
  });
});
