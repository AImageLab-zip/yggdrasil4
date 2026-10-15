import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateIdentity, ready, uuidv7 } from "@yggdrasil/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  findAccount,
  readPin,
  removeAccount,
  saveAccount,
  writePin,
  writePrivate,
} from "../src/config.ts";
import { ProjectIndex } from "../src/project.ts";
import { UploadRun } from "../src/run.ts";
import { UploadState } from "../src/state.ts";

const dir = mkdtempSync(join(tmpdir(), "ygg-config-"));
const previous = process.env.YGG_CONFIG_DIR;

beforeAll(async () => {
  process.env.YGG_CONFIG_DIR = dir;
  await ready();
});
afterAll(() => {
  if (previous === undefined) delete process.env.YGG_CONFIG_DIR;
  else process.env.YGG_CONFIG_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
});

const account = (email: string, server = "https://ygg.example.org") => ({
  server,
  email,
  userId: uuidv7(),
  deviceSlot: uuidv7(),
  deviceKey: "AAAA",
  refresh: "token",
});

describe("credentials", () => {
  it("keeps accounts readable by the user only, the last one signed in current", async () => {
    await saveAccount(account("ada@example.org"));
    await saveAccount(account("bruno@example.org"));
    const path = join(dir, "credentials.json");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect((await findAccount())?.email).toBe("bruno@example.org");
    expect((await findAccount(undefined, "ada@example.org"))?.email).toBe("ada@example.org");
    await removeAccount("https://ygg.example.org", "bruno@example.org");
    // No current account: the only one left.
    expect((await findAccount())?.email).toBe("ada@example.org");
    await saveAccount(account("ada@example.org", "https://other.example.org"));
    expect((await findAccount(undefined, "ada@example.org"))?.server).toBe(
      "https://other.example.org",
    );
    expect((await findAccount("https://ygg.example.org"))?.email).toBe("ada@example.org");
    expect(readFileSync(path, "utf8")).not.toContain("bruno");
  });

  it("writes the same file many times at once without collisions", async () => {
    const path = join(dir, "busy", "file.txt");
    await Promise.all(Array.from({ length: 20 }, (_, i) => writePrivate(path, `write ${i}`)));
    expect(readFileSync(path, "utf8")).toMatch(/^write \d+$/);
    expect(readdirSync(join(dir, "busy"))).toEqual(["file.txt"]);
  });

  it("pins a project's log per server and account", async () => {
    const pin = { root: "aa", seq: 3, head: "bb" };
    await writePin("https://a.example.org", "u1", "p1", pin);
    expect(await readPin("https://a.example.org", "u1", "p1")).toEqual(pin);
    expect(await readPin("https://a.example.org", "u2", "p1")).toBeUndefined();
  });
});

describe("kept uploads", () => {
  it("seals the run under the identity's draft key and opens it only for the same upload", async () => {
    const identity = generateIdentity();
    const userId = uuidv7();
    const projectId = uuidv7();
    const state = await UploadState.of(identity, userId, "https://s", projectId, "/data/a");
    const run = new UploadRun();
    const patientId = run.id("patient:file:MRN-1");
    run.complete.add("series#uid:2.25.1");
    await state.save({
      server: "https://s",
      projectId,
      folder: "/data/a",
      siteId: "site",
      pseudonyms: [["file:MRN-1", "P-001"]],
      timepoints: [["file:MRN-1/S1", "baseline"]],
      run: run.snapshot(),
    });
    const sealed = readFileSync(state.path);
    expect(sealed.includes(Buffer.from("P-001"))).toBe(false);
    expect(sealed.includes(Buffer.from("MRN-1"))).toBe(false);

    const kept = await state.load();
    expect(kept?.pseudonyms).toEqual([["file:MRN-1", "P-001"]]);
    const restored = UploadRun.restore(kept?.run ?? run.snapshot());
    expect(restored.id("patient:file:MRN-1")).toBe(patientId);
    expect(restored.complete.has("series#uid:2.25.1")).toBe(true);

    // Another folder is another upload; another identity cannot open this one.
    const other = await UploadState.of(identity, userId, "https://s", projectId, "/data/b");
    expect(other.path).not.toBe(state.path);
    expect(await other.load()).toBeUndefined();
    const stranger = await UploadState.of(
      generateIdentity(),
      userId,
      "https://s",
      projectId,
      "/data/a",
    );
    expect(stranger.path).toBe(state.path);
    expect(await stranger.load()).toBeUndefined();

    await state.discard();
    expect(await state.load()).toBeUndefined();
  });

  it("writes saves in the order they were made, the last one kept", async () => {
    const identity = generateIdentity();
    const projectId = uuidv7();
    const state = await UploadState.of(identity, uuidv7(), "https://s", projectId, "/data/c");
    const kept = (siteId: string) => ({
      server: "https://s",
      projectId,
      folder: "/data/c",
      siteId,
      pseudonyms: [],
      timepoints: [],
      run: new UploadRun().snapshot(),
    });
    await Promise.all(Array.from({ length: 20 }, (_, i) => state.save(kept(`site-${i}`))));
    expect((await state.load())?.siteId).toBe("site-19");
  });
});

describe("upload runs", () => {
  const index = (rows: { patients?: string[]; studies?: string[]; series?: string[] }) => {
    const out = new ProjectIndex();
    for (const id of rows.patients ?? []) out.patients.set(id, { id } as never);
    for (const id of rows.studies ?? []) out.studies.set(id, { id } as never);
    for (const id of rows.series ?? []) out.series.set(id, { id } as never);
    return out;
  };

  it("forgets rows deleted since an earlier run, with what was stored under them", () => {
    const run = new UploadRun();
    const patient = run.id("patient:file:A");
    const study = run.id("study:file:A/s1");
    const kept = run.id("series:k1");
    run.id("series:k2");
    for (const key of ["patient:file:A", "study:file:A/s1", "series:k1", "series:k2"]) {
      run.written.add(key);
    }
    // A patient that existed before the run, found by pseudonym: no ID of the run's.
    run.written.add("patient:file:B");
    for (const series of ["k1", "k2"]) {
      run.written.add(`geometry:${series}`);
      run.written.add(`thumbnail:${series}`);
      run.complete.add(`${series}#uid:1`);
      run.assetIds.set(`${series}#uid:1`, uuidv7());
      run.finished.add(series);
      run.uploaded.set(series, {
        patientId: patient,
        studyId: study,
        seriesId: run.id(`series:${series}`),
      });
    }

    run.forgetMissing(index({ patients: [patient], studies: [study], series: [kept] }));

    expect(run.id("patient:file:A")).toBe(patient);
    expect(run.id("series:k1")).toBe(kept);
    expect(run.finished.has("k1")).toBe(true);
    expect(run.complete.has("k1#uid:1")).toBe(true);
    // k2 was deleted: written again under a new ID, its asset sent again.
    expect(run.written.has("series:k2")).toBe(false);
    expect(run.written.has("geometry:k2")).toBe(false);
    expect(run.written.has("thumbnail:k2")).toBe(false);
    expect(run.finished.has("k2")).toBe(false);
    expect(run.uploaded.has("k2")).toBe(false);
    expect(run.complete.has("k2#uid:1")).toBe(false);
    expect(run.assetIds.has("k2#uid:1")).toBe(false);
    // The pre-existing patient is looked up by pseudonym again.
    expect(run.written.has("patient:file:B")).toBe(false);
  });

  it("keeps adopted series across a snapshot", () => {
    const run = new UploadRun();
    const id = uuidv7();
    run.adopt("k1", id);
    const restored = UploadRun.restore(run.snapshot());
    expect(restored.adopted.has("k1")).toBe(true);
    expect(restored.owns(id)).toBe(true);
    expect(restored.written.has("series:k1")).toBe(true);
  });
});
