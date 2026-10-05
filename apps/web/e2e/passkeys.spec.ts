import { expect, test } from "@playwright/test";
import { addVirtualAuthenticator, createUser, signInWithOtp, uniqueEmail } from "./helpers.ts";

test("register a passkey, then sign in with it", async ({ page }) => {
  await addVirtualAuthenticator(page);
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await expect(page.getByRole("heading", { name: "Set up your keys" })).toBeVisible();

  await page.getByRole("button", { name: email }).click();
  await page.getByRole("menuitem", { name: "Passkeys" }).click();
  await expect(page.getByText("No passkeys yet.")).toBeVisible();
  await page.getByLabel("Name (optional)").fill("E2E authenticator");
  await page.getByRole("button", { name: "Add passkey" }).click();

  const passkey = page.locator('[data-guide="passkey"]');
  await expect(passkey).toHaveCount(1);
  await expect(passkey).toContainText("E2E authenticator");
  await expect(passkey).toContainText("Can unlock keys");

  await page.getByRole("button", { name: email }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in");

  await page.getByRole("button", { name: "Sign in with passkey" }).click();
  await expect(page).toHaveURL("/");
  // The sign-in ceremony evaluated PRF: key setup can use that passkey right away.
  await expect(page.getByRole("heading", { name: "Set up your keys" })).toBeVisible();
  await expect(page.getByText("This passkey unlocks your keys.")).toBeVisible();

  await page.goto("/devices");
  await expect(page.locator('[data-guide="device"][data-current]')).toContainText("Passkey");
});

test("delete a passkey", async ({ page }) => {
  await addVirtualAuthenticator(page);
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await expect(page.getByRole("heading", { name: "Set up your keys" })).toBeVisible();
  await page.goto("/passkeys");
  await page.getByRole("button", { name: "Add passkey" }).click();
  await expect(page.locator('[data-guide="passkey"]')).toContainText("Unnamed passkey");

  await page.getByRole("button", { name: "Delete" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete this passkey?" });
  await dialog.getByRole("button", { name: "Delete" }).click();

  await expect(page.getByText("No passkeys yet.")).toBeVisible();
});

test("a superadmin must register a passkey before anything else", async ({ page }) => {
  await addVirtualAuthenticator(page);
  const email = createUser(uniqueEmail("root"), { superadmin: true });
  await signInWithOtp(page, email);

  await expect(page).toHaveURL("/passkeys");
  await expect(page.getByRole("heading", { name: "Register a passkey to continue" })).toBeVisible();
  await page.goto("/devices");
  await expect(page).toHaveURL("/passkeys");

  await page.getByRole("button", { name: "Add passkey" }).click();
  await expect(page.locator('[data-guide="passkey"]')).toHaveCount(1);
  await page.getByRole("button", { name: "Sign in with the new passkey" }).click();

  // A superadmin's start page is the console.
  await expect(page).toHaveURL("/admin/projects");
  await page.goto("/devices");
  await expect(page.getByRole("heading", { name: "Devices" })).toBeVisible();
  await expect(page.locator('[data-guide="device"][data-current]')).toContainText("Passkey");
});
