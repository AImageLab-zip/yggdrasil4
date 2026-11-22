import { describe, expect, it } from "vitest";
import type { Project } from "../projects/data.ts";
import type { Member } from "../projects/members.ts";
import { soleAdminOf } from "./soleAdmin.ts";

const ME = "me";

const project = (id: string, role: string): Project =>
  ({
    id,
    title: id,
    membership: { role, permissions: [], flags: {}, siteId: null },
  }) as unknown as Project;

const member = (userId: string, role: string, state: Member["state"] = "active"): Member =>
  ({ userId, role, state }) as unknown as Member;

describe("soleAdminOf", () => {
  const projects = [
    project("alone", "admin"),
    project("shared", "admin"),
    project("reader", "annotator"),
  ];
  const members: Record<string, Member[]> = {
    alone: [member(ME, "admin"), member("b", "annotator"), member("c", "admin", "removed")],
    shared: [member(ME, "admin"), member("d", "admin")],
    reader: [member(ME, "annotator")],
  };

  it("lists the projects whose only active admin is the account", () => {
    expect(soleAdminOf(ME, projects, (id) => members[id]).map((p) => p.id)).toEqual(["alone"]);
  });

  it("leaves out projects whose members are not known yet", () => {
    expect(soleAdminOf(ME, projects, () => undefined)).toEqual([]);
  });

  it("does not count an admin still waiting for the key", () => {
    const waiting = { alone: [member(ME, "admin"), member("e", "admin", "awaiting_key")] };
    expect(soleAdminOf(ME, [projects[0] as Project], (id) => waiting[id as "alone"])).toHaveLength(
      1,
    );
  });
});
