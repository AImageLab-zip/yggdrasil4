import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { type CDPSession, expect, type Locator, type Page } from "@playwright/test";
import { ok, Session } from "../../../scripts/seed/client.ts";
import { ADMIN_COMMAND, API_PORT, apiEnv, MAILPIT_API, SITE_URL, WEB_URL } from "./env.ts";

const root = new URL("../../..", import.meta.url).pathname;

/** A fresh address per test, so tests never read each other's mail. */
export function uniqueEmail(label = "user"): string {
  return `${label}-${randomUUID()}@e2e.example.org`;
}

/** Letters only, so a title never holds the eight digits that `readOtp` takes for a code. */
export function letters(n = 10): string {
  return Array.from({ length: n }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join("");
}

/** Submits a request from Node as the form does: a verify-email code, then the request. */
export async function submitRequest(email: string, title: string): Promise<string> {
  const session = new Session(`http://127.0.0.1:${API_PORT}`, WEB_URL);
  const asked = new Date(Date.now() - 1000);
  const sent = await session.api.POST("/v1/auth/otp", { body: { email, purpose: "verify-email" } });
  expect(sent.response.status).toBe(202);
  const code = await readOtp(email, asked);
  const verified = ok(
    await session.api.POST("/v1/auth/otp/verify", {
      body: { email, code, purpose: "verify-email" },
    }),
    "verifying the requester's address",
  );
  if (verified.purpose !== "verify-email") throw new Error("unexpected verification purpose");
  const receipt = ok(
    await session.api.POST("/v1/project-requests", {
      body: {
        verificationToken: verified.verificationToken,
        requesterName: "Ada Requester",
        institution: "E2E Institute",
        projectTitle: title,
        summary: "Annotate synthetic scans.",
        modalities: ["CT"],
        dataVolume: "10 patients",
        annotators: 2,
        ethics: "pending",
        duration: "6 months",
        support: "hosted",
      },
    }),
    "submitting a project request",
  );
  return receipt.id;
}

/** Runs `ygg-admin` against the E2E database (or `ADMIN_COMMAND`'s); returns what it prints. */
export function yggAdmin(...args: string[]): string {
  const [command = "uv", ...prefix] = ADMIN_COMMAND;
  return execFileSync(command, [...prefix, ...args], {
    cwd: root,
    // An overridden command reaches its own server's settings (`docker compose exec`).
    env: process.env.YGG_E2E_ADMIN ? process.env : { ...process.env, ...apiEnv },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

/** Runs one SQL statement on the E2E database, as an operator with database access could. */
export function operatorSql(statement: string, params: readonly string[]): void {
  const script =
    "import json, sys, psycopg\n" +
    "with psycopg.connect(sys.argv[1]) as db:\n" +
    "    db.execute(sys.argv[2], json.loads(sys.argv[3]))\n";
  const url = apiEnv.YGG_DATABASE_URL ?? "";
  execFileSync("uv", ["run", "python", "-c", script, url, statement, JSON.stringify(params)], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/**
 * Runs `command` without blocking the event loop, unlike `spawnSync`: a long synchronous run
 * leaves keep-alive sockets the server closed meanwhile unnoticed, and the next request on one
 * fails ("other side closed"). Resolves with the exit status and what it printed.
 */
export function run(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: options.timeout,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

/** Creates an account in the E2E database (`ygg-admin create-user` / `create-superadmin`). */
export function createUser(email: string, { superadmin = false } = {}): string {
  yggAdmin(superadmin ? "create-superadmin" : "create-user", email);
  return email;
}

/** The subject of a superadmin's notice of a new project request, before the title. */
export const NOTICE_SUBJECT = "New project request: ";

interface MailpitSearch {
  messages: { ID: string; Created: string; Subject: string }[];
}

/**
 * The text of the newest email to `email` whose subject matches `subject`, sent at or after
 * `after`, read through the Mailpit API (CRLF line endings become LF).
 */
export async function readMail(
  email: string,
  subject: RegExp,
  after = new Date(0),
): Promise<string> {
  let text: string | undefined;
  await expect
    .poll(
      async () => {
        const query = new URLSearchParams({ query: `to:"${email}"` });
        const found = (await (
          await fetch(`${MAILPIT_API}/search?${query}`)
        ).json()) as MailpitSearch;
        const newest = found.messages.find(
          (m) => new Date(m.Created) >= after && subject.test(m.Subject),
        );
        if (!newest) return undefined;
        const message = (await (await fetch(`${MAILPIT_API}/message/${newest.ID}`)).json()) as {
          Text: string;
        };
        text = message.Text.replaceAll("\r\n", "\n");
        return text;
      },
      { message: `email "${subject.source}" to ${email}`, timeout: 20_000 },
    )
    .toBeDefined();
  return text as string;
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
        // Superadmins also get notices of new project requests (WP-75), which hold no code.
        const newest = found.messages.find(
          (m) => new Date(m.Created) >= after && !m.Subject.startsWith(NOTICE_SUBJECT),
        );
        if (!newest) return undefined;
        const message = (await (await fetch(`${MAILPIT_API}/message/${newest.ID}`)).json()) as {
          Text: string;
        };
        code = /\b(\d{8})\b/.exec(message.Text)?.[1];
        return code;
      },
      { message: `sign-in code for ${email}`, timeout: 20_000 },
    )
    .toBeDefined();
  return code as string;
}

/**
 * A CDP virtual authenticator: a platform passkey provider with user verification and PRF (unless
 * `prf` is false), which answers WebAuthn prompts on its own.
 */
export async function addVirtualAuthenticator(
  page: Page,
  { prf = true } = {},
): Promise<CDPSession> {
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
      hasPrf: prf,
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

/**
 * Unlocks the keys with a recovery code on the unlock screen, then trusts this browser (so a
 * reload unlocks again) or not, and waits for the start page.
 */
export async function unlockWithRecoveryCode(
  page: Page,
  code: string,
  { trust = false } = {},
): Promise<void> {
  await page.getByRole("textbox", { name: "Recovery code" }).fill(code);
  await page.getByRole("button", { name: "Unlock with recovery code" }).click();
  await page.getByRole("button", { name: trust ? "Trust this device" : "Not now" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
}

/**
 * Completes first-time key setup from the setup screen and waits for the start page. Returns the
 * recovery code.
 */
export async function setUpKeys(
  page: Page,
  { passkey = false, trustDevice = true } = {},
): Promise<string> {
  await expect(page.getByRole("heading", { name: "Set up your keys" })).toBeVisible();
  if (passkey) {
    await page.getByRole("button", { name: "Add a passkey" }).click();
    await expect(page.getByText("This passkey unlocks your keys.")).toBeVisible();
  }
  if (!trustDevice) await page.getByText("Trust this device").click();
  await expect(page.getByRole("checkbox", { name: "Trust this device" })).toBeChecked({
    checked: trustDevice,
  });
  await page.getByRole("button", { name: "Continue" }).click();
  const code = await writeDownRecoveryCode(page);
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  return code;
}

/** Reads a recovery code that is shown, then confirms it with the words asked for. */
export async function writeDownRecoveryCode(page: Page): Promise<string> {
  const wordList = page.locator('[data-guide="recovery-word"]');
  await expect(wordList).toHaveCount(24);
  const words = await wordList.allTextContents();
  await page.getByRole("button", { name: "I have written it down" }).click();
  // Required labels end with a marker that is hidden from the accessible name.
  const labelList = page.locator("label", { hasText: /^Word \d+\*?$/ });
  await expect(labelList).toHaveCount(3);
  const labels = await labelList.allTextContents();
  for (const label of labels) {
    const position = Number(/\d+/.exec(label)?.[0]);
    await page
      .getByRole("textbox", { name: `Word ${position}`, exact: true })
      .fill(words[position - 1] ?? "");
  }
  await page.getByRole("button", { name: "Confirm" }).click();
  return words.join(" ");
}

/** Opens the account menu and picks `item`. */
export async function accountMenu(page: Page, email: string, item: string): Promise<void> {
  await page.getByRole("button", { name: email }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

/** A new superadmin with a passkey session, on the console's projects table. Returns the email. */
export async function signInAsSuperadmin(page: Page): Promise<string> {
  await addVirtualAuthenticator(page);
  const email = createUser(uniqueEmail("root"), { superadmin: true });
  await signInWithOtp(page, email);
  await expect(page).toHaveURL("/passkeys");
  await page.getByRole("button", { name: "Add passkey" }).click();
  await expect(page.locator('[data-guide="passkey"]')).toHaveCount(1);
  await page.getByRole("button", { name: "Sign in with the new passkey" }).click();
  await expect(page).toHaveURL("/admin/projects");
  await expect(page.getByRole("heading", { name: "Console" })).toBeVisible();
  return email;
}

/**
 * The terms of use and the privacy notice inside `scope` (WP-54): links to the landing site's
 * pages, which resolve and still carry their draft banner.
 */
export async function expectLegalLinks(scope: Locator): Promise<void> {
  const page = scope.page();
  for (const [guide, path, title] of [
    ["legal-terms", "/terms/", "Terms of use"],
    ["legal-privacy", "/privacy/", "Privacy notice"],
  ] as const) {
    const link = scope.locator(`[data-guide="${guide}"]`);
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute("href", `${SITE_URL}${path}`);
    await expect(link).toHaveAttribute("target", "_blank");
    const response = await page.request.get(`${SITE_URL}${path}`);
    expect(response.status(), `${SITE_URL}${path}`).toBe(200);
    const html = await response.text();
    expect(html).toContain(`<title>${title}`);
    expect(html).toContain("DRAFT, pending review");
  }
}
