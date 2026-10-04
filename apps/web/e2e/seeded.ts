/**
 * The seeded E2E database (`seed.setup.ts`): the project `seed-demo` and its accounts, whose
 * recovery codes the seed wrote to `SEED_DIR`. Seeded accounts are shared, and two sign-ins of one
 * address at once could read each other's codes from Mailpit, so specs that sign them in run
 * serially in one file.
 */
import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import {
  ready,
  replayLog,
  type SignedRecordBytes,
  signRecord,
  unlockBundle,
  uuidv7,
} from "@yggdrasil/crypto";
import { fromBase64, ok, Session, toBase64 } from "../../../scripts/seed/client.ts";
import { API_PORT, SEED_DIR, WEB_URL } from "./env.ts";
import { signInWithOtp } from "./helpers.ts";

export const SEED_SLUG = "seed-demo";
export const SEED_TITLE = "Demo: synthetic imaging";
/** Admin of `seed-demo`. */
export const ADA = "ada@seed.example.org";
/** Annotator of `seed-demo`, scoped to the Bologna site. */
export const CHIARA = "chiara@seed.example.org";

function recoveryCode(email: string): string {
  const users = JSON.parse(readFileSync(`${SEED_DIR}/users.json`, "utf8")) as Record<
    string,
    { recoveryCode: string }
  >;
  const user = users[email];
  if (!user) throw new Error(`the seed has no recovery code for ${email}`);
  return user.recoveryCode;
}

/** Signs a seeded account in and unlocks its keys with its recovery code, without trusting. */
export async function signInSeeded(page: Page, email: string): Promise<void> {
  await signInWithOtp(page, email);
  await page.getByRole("textbox", { name: "Recovery code" }).fill(recoveryCode(email));
  await page.getByRole("button", { name: "Unlock with recovery code" }).click();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
}

/** An API session of Ada, the seed project's admin, with her unlocked identity. */
async function adminClient() {
  await ready();
  const session = new Session(`http://127.0.0.1:${API_PORT}`, WEB_URL);
  const me = await session.signIn(ADA);
  const keys = ok(await session.api.GET("/v1/me/keys"), "reading the keys");
  const slot = keys.slots.find((s) => s.kind === "recovery");
  if (!slot) throw new Error("the seeded admin has no recovery slot");
  const { identity } = await unlockBundle(
    {
      userId: me.id,
      publicKeys: { x25519: fromBase64(keys.x25519), ed25519: fromBase64(keys.ed25519) },
      sealed: fromBase64(keys.bundle),
      slots: keys.slots.map((s) => ({ kind: s.kind, id: s.id, wrapped: fromBase64(s.wrapped) })),
    },
    slot.id,
    { kind: "recovery", code: recoveryCode(ADA) },
  );
  return { session, userId: me.id, identity };
}

async function projectId(session: Session): Promise<string> {
  const projects = ok(await session.api.GET("/v1/projects"), "listing projects");
  const project = projects.find((p) => p.slug === SEED_SLUG);
  if (!project) throw new Error(`no project ${SEED_SLUG}`);
  return project.id;
}

/** Ada invites `email` to `seed-demo` (which creates the account) with a signed invitation. */
export async function inviteToSeed(email: string, role = "viewer"): Promise<string> {
  const { session, userId, identity } = await adminClient();
  const id = await projectId(session);
  const params = { path: { project_id: id } };
  const entries = ok(
    await session.api.GET("/v1/projects/{project_id}/log", { params }),
    "reading the log",
  );
  const signed: SignedRecordBytes[] = entries.map((e) => ({
    record: fromBase64(e.record),
    signature: fromBase64(e.signature),
  }));
  const state = await replayLog(id, signed);
  const { record, signature } = signRecord(identity.ed25519.privateKey, {
    type: "invitation",
    invitationId: uuidv7(),
    email,
    role,
    projectId: id,
    seq: state.head.seq + 1,
    previous: state.head.hash,
    signer: userId,
  });
  ok(
    await session.api.POST("/v1/projects/{project_id}/invitations", {
      params,
      body: {
        record: { record: toBase64(record), signature: toBase64(signature), signer: userId },
      },
    }),
    `inviting ${email}`,
  );
  return id;
}
