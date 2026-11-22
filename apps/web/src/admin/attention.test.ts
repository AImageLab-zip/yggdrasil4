import { createIntl } from "react-intl";
import { describe, expect, it } from "vitest";
import type { AdminProject, InstanceHealth } from "./data.ts";
import { troubles } from "./OverviewPage.tsx";

const intl = createIntl({ locale: "en", messages: {} });

function project(id: string, over: Partial<AdminProject["usage"]>, admins = 2): AdminProject {
  return {
    id,
    slug: id,
    quotas: { storageBytes: 100, members: 10, processors: 1 },
    usage: { storageBytes: 0, jobsFailed7d: 0, ...over },
    recovery: { mode: "re-share", adminsWithKey: admins },
  } as unknown as AdminProject;
}

const healthy = {
  status: "ok",
  database: { status: "ok" },
  storage: { status: "ok" },
  email: { status: "ok", failed24H: 0 },
  queue: { status: "ok", failed24H: 0, oldestDueSeconds: null },
  exportWorker: { status: "ok" },
  migrations: { pending: false },
} as unknown as InstanceHealth;

describe("needs attention", () => {
  it("is empty when all is well", () => {
    expect(troubles(intl, healthy, [project("a", {})], [project("a", {})], [])).toEqual([]);
  });

  it("lists services, then projects near trouble", () => {
    const health = {
      ...healthy,
      status: "degraded",
      exportWorker: { status: "not-seen" },
    } as InstanceHealth;
    const found = troubles(
      intl,
      health,
      [project("full", { storageBytes: 95 }), project("half", { storageBytes: 50 })],
      [project("jobs", { jobsFailed7d: 3 })],
      [project("lone", {}, 1)],
    );
    expect(found.map((t) => [t.project?.slug ?? null, t.text])).toEqual([
      [null, "The export worker is not running"],
      ["lone", "Only one admin can restore access"],
      ["full", "Storage at 95% of its quota"],
      ["jobs", "3 failed jobs, 7\u00a0days"],
    ]);
  });
});

describe("members search", () => {
  it("matches the name or the email", async () => {
    const { matchMembers } = await import("./ProjectPage.tsx");
    const members = [
      { email: "ada@lab.org", displayName: "Ada Rossi" },
      { email: "bo@lab.org", displayName: null },
    ];
    expect(matchMembers(members, " rossi ").map((m) => m.email)).toEqual(["ada@lab.org"]);
    expect(matchMembers(members, "BO@").map((m) => m.email)).toEqual(["bo@lab.org"]);
    expect(matchMembers(members, "")).toHaveLength(2);
  });
});
