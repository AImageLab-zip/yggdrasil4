import { expect, test } from "@playwright/test";
import { createUser, readOtp, signInWithOtp, uniqueEmail } from "./helpers.ts";

test("email code sign-in and sign-out", async ({ page }) => {
  const email = createUser(uniqueEmail());

  await signInWithOtp(page, email);
  await expect(page.getByRole("heading", { name: "Set up your keys" })).toBeVisible();
  await expect(page).toHaveURL("/");

  await page.getByRole("button", { name: email }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in");

  // The session is gone: protected pages send the user back to sign-in.
  await page.goto("/devices");
  await expect(page).toHaveURL("/sign-in?redirect=%2Fdevices");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("sign-in returns to the page that asked for it", async ({ page }) => {
  const email = createUser(uniqueEmail());

  await page.goto("/devices");
  await expect(page).toHaveURL(/\/sign-in\?redirect=%2Fdevices$/);
  const requested = new Date(Date.now() - 1000);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  // Pasted codes may carry spaces; the field keeps the digits and submits itself.
  const code = await readOtp(email, requested);
  await page.getByLabel("Code").fill(`${code.slice(0, 3)} ${code.slice(3)}`);

  await expect(page).toHaveURL("/devices");
  await expect(page.getByRole("heading", { name: "Devices" })).toBeVisible();
});

test("a wrong code gets a plain error", async ({ page }) => {
  const email = createUser(uniqueEmail());

  await page.goto("/sign-in");
  const requested = new Date(Date.now() - 1000);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  const code = await readOtp(email, requested);
  const wrong = code === "00000000" ? "11111111" : "00000000";
  await page.getByLabel("Code").fill(wrong);

  await expect(page.getByText(/^Wrong or expired code\./)).toBeVisible();
  await expect(page).toHaveURL("/sign-in");
});

test("an expired access token is refreshed without leaving the page", async ({ page, context }) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await expect(page.getByRole("heading", { name: "Set up your keys" })).toBeVisible();

  // `__Host-` cookies (Secure, Path=/, no Domain) must survive on http://localhost (Chrome
  // treats it as a secure context).
  const cookies = await context.cookies();
  expect(cookies.map((c) => c.name).sort()).toEqual(["__Host-ygg_access", "__Host-ygg_refresh"]);
  for (const cookie of cookies) {
    expect(cookie).toMatchObject({ path: "/", secure: true, httpOnly: true, sameSite: "Strict" });
  }

  await context.clearCookies({ name: "__Host-ygg_access" });
  const refreshes: string[] = [];
  page.on("request", (r) => r.url().endsWith("/v1/auth/refresh") && refreshes.push(r.url()));
  await page.getByRole("button", { name: email }).click();
  await page.getByRole("menuitem", { name: "Devices" }).click();

  await expect(page.getByRole("heading", { name: "Devices" })).toBeVisible();
  await expect(page.getByText("This device")).toBeVisible();
  expect(refreshes).toHaveLength(1);
});
