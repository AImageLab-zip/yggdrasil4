// @vitest-environment node
import { QueryClient, queryOptions } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

// WP-53: the `deid-uid` secret is create-only. An admin whose creation loses the race (409
// `secret-exists`) uses the stored secret, never its own.

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const fromBase64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

interface Stored {
  name: string;
  value: { id: string; epoch: number; enc: string };
  updatedAt: string;
}
const server = { secrets: [] as Stored[], created: [] as unknown[] };
/** What another admin stores between this client's read and its create. */
let racing: Stored | undefined;

vi.mock("../api/client.ts", async (original) => {
  const actual = await original<typeof import("../api/client.ts")>();
  const GET = async () => ({ data: server.secrets, response: new Response(null) });
  const POST = async (_path: string, init: { body: Stored["value"] }) => {
    server.created.push(init.body);
    if (racing) server.secrets.push(racing);
    racing = undefined;
    if (server.secrets.length > 0) {
      const problem = { type: "urn:ygg:problem:secret-exists", title: "Conflict", status: 409 };
      return { error: problem, response: new Response(null, { status: 409 }) };
    }
    const secret = { name: "deid-uid", value: init.body, updatedAt: "2026-10-07T00:00:00Z" };
    server.secrets.push(secret);
    return { data: secret, response: new Response(null, { status: 201 }) };
  };
  return { ...actual, api: { GET, POST } };
});

// Sealing is the identity here: the test is about which bytes the client keeps.
vi.mock("../crypto/keys.ts", () => ({
  keyWorker: () => ({
    sealSmall: async (_project: string, _context: unknown, value: Uint8Array) => ({
      epoch: 1,
      sealed: value.slice(),
    }),
  }),
  toBase64,
}));

vi.mock("./data.ts", async () => {
  const { api } = await import("../api/client.ts");
  return {
    projectKeysQuery: (projectId: string) =>
      queryOptions({ queryKey: ["keys", projectId], queryFn: () => true }),
    secretsQuery: (projectId: string) =>
      queryOptions({
        queryKey: ["projects", projectId, "secrets"],
        queryFn: async () => (await api.GET("/v1/projects/{project_id}/secrets", {} as never)).data,
      }),
    openedQuery: (projectId: string, text: Stored["value"]) =>
      queryOptions({
        queryKey: ["opened", projectId, text.id],
        queryFn: () => fromBase64(text.enc),
      }),
  };
});

const { ensureDeidSecret } = await import("./deidSecret.ts");

const PROJECT = "019a0000-0000-7000-8000-000000000000";

function stored(bytes: Uint8Array): Stored {
  return {
    name: "deid-uid",
    value: { id: crypto.randomUUID(), epoch: 1, enc: toBase64(bytes) },
    updatedAt: "2026-10-07T00:00:00Z",
  };
}

describe("ensureDeidSecret", () => {
  beforeEach(() => {
    server.secrets = [];
    server.created = [];
    racing = undefined;
  });

  it("creates the secret when the project has none", async () => {
    const value = await ensureDeidSecret(new QueryClient(), PROJECT);
    expect(server.created).toHaveLength(1);
    expect(toBase64(value)).toBe(server.secrets[0]?.value.enc);
  });

  it("uses the stored secret when another admin created it first (409)", async () => {
    const first = crypto.getRandomValues(new Uint8Array(32));
    racing = stored(first);
    const queryClient = new QueryClient();
    const value = await ensureDeidSecret(queryClient, PROJECT);
    expect(server.created).toHaveLength(1);
    expect(server.secrets).toHaveLength(1);
    expect(value).toEqual(first);
    // Later reads agree.
    expect(await ensureDeidSecret(queryClient, PROJECT)).toEqual(first);
    expect(server.created).toHaveLength(1);
  });

  it("reads an existing secret without creating one", async () => {
    const first = crypto.getRandomValues(new Uint8Array(32));
    server.secrets.push(stored(first));
    expect(await ensureDeidSecret(new QueryClient(), PROJECT)).toEqual(first);
    expect(server.created).toHaveLength(0);
  });
});
