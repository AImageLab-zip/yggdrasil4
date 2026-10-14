import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../annotate/api.ts";
import { fromBase64 } from "../crypto/keys.ts";
import type { PatientEntry } from "../data/projectIndex.ts";
import { registry } from "../plugins.ts";
import { buildMigration, type Group, type Survey, surveyedDigest } from "./migration.ts";

// The worker "seals" by copying, so the test reads what would be encrypted.
vi.mock("../crypto/keys.ts", async (original) => {
  const actual = await original<typeof import("../crypto/keys.ts")>();
  return {
    ...actual,
    keyWorker: () => ({
      sealSmall: async (_project: string, _context: unknown, value: Uint8Array) => ({
        epoch: 1,
        sealed: value.slice(),
      }),
      sealAnnotation: async (_project: string, _annotation: unknown, value: Uint8Array) => ({
        epoch: 1,
        sealed: value.slice(),
        signedBy: { user: "admin", signature: new Uint8Array(64) },
      }),
    }),
  };
});

const opened = (enc: string) => JSON.parse(new TextDecoder().decode(fromBase64(enc)));

const options = (...ids: string[]) => ({ options: ids.map((id) => ({ id, name: id })) });

const draft = JSON.stringify({
  manifestVersion: 3,
  tasks: [{ id: "grade", type: "ygg.classification.single@1", config: options("lgg", "high") }],
  structure: {
    clinicalForm: [{ id: "sex", type: "ygg.classification.single@1", config: options("f", "m") }],
  },
});

const group = (key: string, rest: Partial<Group>): Group => ({
  key,
  holder: "task",
  holderId: "grade",
  type: "ygg.classification.single@1",
  reason: "item",
  count: 1,
  targets: [],
  ...rest,
});

const row = (id: string, actor: "user" | "processor", target = "p1") =>
  ({
    id,
    revision: 2,
    task: "grade@2",
    type: "ygg.classification.single@1",
    target: { kind: "patient", id: target },
    provenance: { actor: { kind: actor, id: actor === "user" ? "u1" : "proc", version: "1" } },
    assets: [],
  }) as unknown as Annotation;

const survey: Survey = {
  groups: [
    group("task:grade:hgg", { id: "hgg", targets: ["lgg", "high"] }),
    group("task:grade:?", { reason: "unreadable" }),
    group("field:sex:male", {
      holder: "field",
      holderId: "sex",
      id: "male",
      targets: ["f", "m"],
    }),
    group("field:sex:female", {
      holder: "field",
      holderId: "sex",
      id: "female",
      targets: ["f", "m"],
    }),
  ],
  annotations: [
    { row: row("a1", "user"), payload: { body: { choice: "hgg" } }, groups: ["task:grade:hgg"] },
    {
      row: row("a2", "processor"),
      payload: { body: { choice: "hgg" } },
      groups: ["task:grade:hgg"],
    },
    { row: row("a3", "user"), groups: ["task:grade:?"] },
  ],
  patients: [
    {
      entry: {
        id: "p1",
        revision: 4,
        meta: { kind: "patient", pseudonym: "P-1", form: { sex: { choice: "male" } } },
      } as unknown as PatientEntry,
      fields: new Map([["sex", ["field:sex:male"]]]),
    },
    {
      entry: {
        id: "p2",
        revision: 0,
        meta: { kind: "patient", pseudonym: "P-2", form: { sex: { choice: "female" } } },
      } as unknown as PatientEntry,
      fields: new Map([["sex", ["field:sex:female"]]]),
    },
  ],
  unreadablePatients: 0,
  surveyed: { tasks: ["grade"], digest: "0".repeat(64) },
};

describe("buildMigration", () => {
  it("maps what the admin maps and archives the rest", async () => {
    const decisions = new Map([
      ["task:grade:hgg", "high"],
      ["field:sex:male", "m"],
      ["field:sex:female", null],
    ]);
    const { migration, counts } = await buildMigration(
      "project",
      survey,
      decisions,
      draft,
      3,
      registry,
    );
    // The processor's output and the unreadable annotation are archived.
    expect(migration.archive).toEqual(["a2", "a3"]);
    expect(migration.revisions.map((r) => [r.id, r.revision])).toEqual([["a1", 3]]);
    expect(opened(migration.revisions[0]?.payload.enc ?? "")).toEqual({ body: { choice: "high" } });
    expect(migration.patients.map((p) => [p.id, p.encMeta.revision])).toEqual([
      ["p1", 5],
      ["p2", 1],
    ]);
    expect(opened(migration.patients[0]?.encMeta.enc ?? "")).toEqual({
      kind: "patient",
      pseudonym: "P-1",
      form: { sex: { choice: "m" } },
    });
    expect(opened(migration.patients[1]?.encMeta.enc ?? "")).toEqual({
      kind: "patient",
      pseudonym: "P-2",
      archivedForm: [{ field: "sex", value: { choice: "female" }, manifestVersion: 3 }],
    });
    expect(counts).toEqual({ migrated: 1, archived: 2, patients: 2 });
  });

  it("archives by default, and a mapping to an ID the draft lacks", async () => {
    const { migration } = await buildMigration(
      "project",
      survey,
      new Map([["task:grade:hgg", "gone"]]),
      draft,
      3,
      registry,
    );
    expect(migration.archive).toEqual(["a1", "a2", "a3"]);
    expect(migration.revisions).toEqual([]);
  });
});

describe("the survey's digest (WP-107)", () => {
  it("is the server's: SHA-256 of id:revision lines in ID order", async () => {
    expect(
      await surveyedDigest([
        { id: "0192f0c4-0002-7a51-9b3e-5c2a1f0e0002", revision: 3 },
        { id: "0192f0c4-0001-7a51-9b3e-5c2a1f0e0001", revision: 1 },
      ]),
    ).toBe("39d89d5abb56f1503cf32d732899912660d754fb1fd003d14c82a2cde50d5ba4");
  });
});
