import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EncryptedRow, OpenedRow } from "../crypto/data.ts";
import type { ListedRow } from "./projectIndex.ts";

// Review finding G2-M4: a reader that verified revision n of a row refuses an older one, whatever
// the server does in between: answer `sync-expired` (the index is rebuilt) or tombstone the row
// and list it again. The server here is a queue of answers; the worker refuses a revision below
// the floor it is handed, as `openRows` does (`crypto/data.test.ts`).

type Answer = { items: ListedRow[]; next: null } | "sync-expired";
const answers: Answer[] = [];
vi.mock("../api/client.ts", async (original) => {
  const actual = await original<typeof import("../api/client.ts")>();
  const GET = async (path: string) => {
    const answer = path.endsWith("/patients") ? answers.shift() : { items: [], next: null };
    if (answer === undefined) throw new Error(`unexpected request: ${path}`);
    if (answer === "sync-expired") {
      const problem = { type: "urn:ygg:problem:sync-expired", title: "Sync expired" };
      return { error: problem, response: new Response(null, { status: 410 }) };
    }
    return { data: answer, response: new Response(null, { status: 200 }) };
  };
  return { ...actual, api: { GET } };
});
const floors: (number | undefined)[] = [];
const worker = {
  openRows: async (_project: string, _kind: string, rows: readonly EncryptedRow[]) =>
    rows.map((row): OpenedRow => {
      floors.push(row.minRevision);
      if (row.encMeta.revision < (row.minRevision ?? 0)) return { id: row.id, error: "rejected" };
      return {
        id: row.id,
        meta: { kind: "patient", pseudonym: "P-001" },
        revision: row.encMeta.revision,
      };
    }),
};
vi.mock("../crypto/keys.ts", async (original) => ({
  ...(await original<typeof import("../crypto/keys.ts")>()),
  keyWorker: () => worker,
}));

const { syncIndex } = await import("./sync.ts");
const { ProjectIndex } = await import("./projectIndex.ts");

const site = "01928c4e-0000-7000-8000-000000000001";
const id = "01928c4e-0000-7000-8000-0000000000aa";
function patient(revision: number, updatedAt: string, deletedAt: string | null = null): ListedRow {
  const encMeta = { enc: "", epoch: 1, keyMode: "derived" as const, revision };
  return { id, siteId: site, encMeta, createdAt: updatedAt, updatedAt, deletedAt, completion: {} };
}
const page = (...items: ListedRow[]): Answer => ({ items, next: null });

describe("syncIndex revision floor (G2-M4)", () => {
  beforeEach(() => {
    answers.length = 0;
    floors.length = 0;
  });

  it("refuses an older revision after the server answers sync-expired", async () => {
    const index = new ProjectIndex();
    answers.push(page(patient(4, "2026-10-04T10:00:00Z")));
    await syncIndex("p", index);
    expect(index.patients.get(id)?.revision).toBe(4);

    answers.push("sync-expired", page(patient(2, "2026-10-04T09:00:00Z")));
    await syncIndex("p", index);
    expect(floors).toEqual([undefined, 4]);
    expect(index.patients.has(id)).toBe(false);
    expect(index.unreadable.get(id)?.error).toBe("rejected");
  });

  it("refuses an older revision of a row listed again after its tombstone", async () => {
    const index = new ProjectIndex();
    answers.push(page(patient(4, "2026-10-04T10:00:00Z")));
    await syncIndex("p", index);
    answers.push(page(patient(4, "2026-10-04T10:05:00Z", "2026-10-04T10:05:00Z")));
    await syncIndex("p", index);
    expect(index.patients.has(id)).toBe(false);

    answers.push(page(patient(2, "2026-10-04T10:10:00Z")));
    await syncIndex("p", index);
    expect(floors).toEqual([undefined, 4]);
    expect(index.unreadable.get(id)?.error).toBe("rejected");
  });
});
