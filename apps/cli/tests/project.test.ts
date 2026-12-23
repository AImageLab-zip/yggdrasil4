import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createProjectEpoch,
  generateIdentity,
  type Identity,
  type RecordBody,
  ready,
  recordHash,
  sealKey,
  signRecord,
  uuidv7,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Session } from "../src/api.ts";
import { fromBase64, toBase64 } from "../src/bytes.ts";
import { Project } from "../src/project.ts";

// Which identity a project is opened with (spec §8): the one the server holds in a server-encrypted
// project, the account's own in an end-to-end encrypted one, whatever the server answers.

const SERVER = "https://ygg.example.org";

/** A server with one project: its log, and what it answers when asked for an identity. */
async function fakeServer(kind: "server" | "e2e", offers: boolean) {
  const projectId = uuidv7();
  const userId = uuidv7();
  const own = generateIdentity();
  const held = generateIdentity();
  const founder = generateIdentity();
  const founderId = kind === "server" ? projectId : uuidv7();
  const entries: { seq: number; record: string; signature: string }[] = [];
  let previous: Uint8Array = new Uint8Array(32);
  const append = async (body: RecordBody) => {
    const seq = entries.length + 1;
    const signed = signRecord(founder.ed25519.privateKey, {
      ...body,
      projectId,
      seq,
      previous,
      signer: founderId,
    });
    entries.push({ seq, record: toBase64(signed.record), signature: toBase64(signed.signature) });
    previous = await recordHash(signed.record);
  };
  const keysOf = ({ x25519, ed25519 }: Identity) => ({
    x25519: x25519.publicKey,
    ed25519: ed25519.publicKey,
  });
  await append({ type: "genesis", ...keysOf(founder) });
  if (kind === "server") {
    await append({ type: "escrow", x25519: founder.x25519.publicKey });
    await append({ type: "escrow-signer", ed25519: founder.ed25519.publicKey });
  }
  const invitationId = uuidv7();
  await append({ type: "invitation", invitationId, email: "a@example.org", role: "annotator" });
  const member = kind === "server" ? held : own;
  await append({ type: "member-key", userId, invitationId, ...keysOf(member) });
  const epoch = createProjectEpoch();
  await append({ type: "epoch", epoch: 1, publicKey: epoch.publicKey });

  const summary = {
    id: projectId,
    slug: "study",
    title: "Study",
    status: "active",
    membership: { role: "admin", permissions: ["data.upload"] },
  };
  const asked: string[] = [];
  const problem = (status: number, slug: string) =>
    new Response(JSON.stringify({ type: `urn:ygg:problem:${slug}`, title: slug }), {
      status,
      headers: { "content-type": "application/problem+json" },
    });
  vi.stubGlobal("fetch", async (request: Request) => {
    const url = new URL(request.url);
    const path = url.pathname.replace(`/v1/projects/${projectId}`, "") || "/";
    asked.push(path);
    if (path === "/v1/me/invitations") return Response.json([]);
    if (path === "/v1/projects") {
      return Response.json([summary]);
    }
    if (path === "/") {
      return Response.json(summary);
    }
    if (path === "/identity") {
      if (!offers) return Response.json(null);
      const { recipient } = (await request.json()) as { recipient: string };
      const half = async (purpose: "member-encryption-key" | "member-signing-key") =>
        toBase64(
          await sealKey(
            fromBase64(recipient),
            purpose === "member-signing-key" ? held.ed25519.privateKey : held.x25519.privateKey,
            { purpose, subjectId: projectId, epoch: 1 },
          ),
        );
      return Response.json({
        epoch: 1,
        x25519: await half("member-encryption-key"),
        ed25519: await half("member-signing-key"),
      });
    }
    if (path === "/log") {
      const after = Number(url.searchParams.get("after") ?? 0);
      return Response.json(entries.filter((entry) => entry.seq > after));
    }
    if (path === "/wrap") {
      const to = url.searchParams.get("held") === "true" ? held : own;
      const key = toBase64(await wrapEpochKeyFor(projectId, epoch, to.x25519.publicKey));
      return Response.json({ epoch: 1, key, chain: [] });
    }
    return problem(404, "not-found");
  });
  const open = (askForPassword: () => Promise<Identity>) =>
    Project.open(new Session(SERVER, "r"), SERVER, userId, askForPassword, projectId);
  return { open, own, held, asked };
}

const neverAsked = () => Promise.reject(new Error("the data password was asked for"));

beforeEach(async () => {
  await ready();
  vi.stubEnv("YGG_CONFIG_DIR", await mkdtemp(join(tmpdir(), "ygg-cli-")));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("opens a server-encrypted project with the identity the server holds, asking for nothing", async () => {
  const { open, held } = await fakeServer("server", true);
  const project = await open(neverAsked);
  expect(project.held).toBe(true);
  expect(project.identity.ed25519.publicKey).toEqual(held.ed25519.publicKey);
});

it("opens an end-to-end encrypted project with the account's own keys, and then asks no more", async () => {
  const { open, own, asked } = await fakeServer("e2e", false);
  const project = await open(async () => own);
  expect(project.held).toBe(false);
  expect(asked).toContain("/identity");
  asked.length = 0;
  // This machine knows its kind now: the server is not even asked.
  await open(async () => own);
  expect(asked).not.toContain("/identity");
});

it("refuses an identity offered for an end-to-end encrypted project", async () => {
  const { open } = await fakeServer("e2e", true);
  await expect(open(neverAsked)).rejects.toMatchObject({ code: "log-alert" });
});
