import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { type CDPSession, expect, type Page } from "@playwright/test";
import { apiEnv, MAILPIT_API } from "./env.ts";

const root = new URL("../../..", import.meta.url).pathname;

/** A fresh address per test, so tests never read each other's mail. */
export function uniqueEmail(label = "user"): string {
  return `${label}-${randomUUID()}@e2e.example.org`;
}

/** Creates an account in the E2E database (`ygg-admin create-user` / `create-superadmin`). */
export function createUser(email: string, { superadmin = false } = {}): string {
  execFileSync(
    "uv",
    ["run", "ygg-admin", superadmin ? "create-superadmin" : "create-user", email],
    {
      cwd: root,
      env: { ...process.env, ...apiEnv },
      stdio: "ignore",
    },
  );
  return email;
}

interface MailpitSearch {
  messages: { ID: string; Created: string }[];
}

/**
 * The newest sign-in code sent to `email`, read through the Mailpit API. Codes sent before
 * `after` are skipped, so a resent code is not confused with the first one.
 */
export async function readOtp(email: string, after = new Date(0)): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(
      async () => {
        const query = new URLSearchParams({ query: `to:"${email}"` });
        const found = (await (
          await fetch(`${MAILPIT_API}/search?${query}`)
        ).json()) as MailpitSearch;
        const newest = found.messages.find((m) => new Date(m.Created) >= after);
        if (!newest) return undefined;
        const message = (await (await fetch(`${MAILPIT_API}/message/${newest.ID}`)).json()) as {
          Text: string;
        };
        code = /\b(\d{6})\b/.exec(message.Text)?.[1];
        return code;
      },
      { message: `sign-in code for ${email}`, timeout: 20_000 },
    )
    .toBeDefined();
  return code as string;
}

/**
 * A CDP virtual authenticator: a platform passkey provider with user verification and PRF, which
 * answers WebAuthn prompts on its own.
 */
export async function addVirtualAuthenticator(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: true,
    },
  });
  return cdp;
}

/** Signs in through the email-code form and waits until the app has left the sign-in page. */
export async function signInWithOtp(page: Page, email: string): Promise<void> {
  await page.goto("/sign-in");
  const requested = new Date(Date.now() - 1000);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByLabel("Code")).toBeVisible();
  await page.getByLabel("Code").fill(await readOtp(email, requested));
  await expect(page).not.toHaveURL(/\/sign-in/);
}
