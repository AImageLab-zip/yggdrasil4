import { expect, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { accountMenu, createUser, setUpKeys, signInWithOtp, uniqueEmail } from "./helpers.ts";

test("sign-in page has no axe violations", async ({ page }) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expectNoViolations(page);

  await page.getByLabel("Email").fill(uniqueEmail());
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByLabel("Code")).toBeVisible();
  await expectNoViolations(page);
});

test("devices page and About dialog have no axe violations", async ({ page }) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await expect(page.getByRole("heading", { name: "Set up your keys" })).toBeVisible();
  await page.goto("/devices");
  await expect(page.getByText("This device")).toBeVisible();
  await expectNoViolations(page);

  await page.getByRole("button", { name: "About" }).click();
  const about = page.getByRole("dialog", { name: "About Yggdrasil" });
  await expect(about.getByRole("link", { name: /^[0-9a-f]{12}$/ })).toHaveAttribute(
    "href",
    /\/tree\/[0-9a-f]{40}$/,
  );
  await expectNoViolations(page);
});

test("key setup, unlock and security pages have no axe violations", async ({ page }) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await expect(page.getByRole("heading", { name: "Set up your keys" })).toBeVisible();
  await expectNoViolations(page);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator('[data-guide="recovery-word"]')).toHaveCount(24);
  await expectNoViolations(page);
  await page.getByRole("button", { name: "I have written it down" }).click();
  await expect(page.getByRole("button", { name: "Confirm" })).toBeVisible();
  await expectNoViolations(page);

  await page.goto("/");
  await setUpKeys(page);
  await accountMenu(page, email, "Security");
  await expect(page.locator('[data-guide="key-slot"]')).toHaveCount(2);
  await expectNoViolations(page);

  await accountMenu(page, email, "Lock");
  await expect(page.getByRole("heading", { name: "Unlock your keys" })).toBeVisible();
  await page.getByRole("button", { name: "Unlock with recovery code" }).click();
  await expectNoViolations(page);
});
