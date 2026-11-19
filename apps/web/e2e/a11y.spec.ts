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
  await setUpKeys(page);
  await page.goto("/devices");
  await expect(page.getByText("This device")).toBeVisible();
  await expectNoViolations(page);

  await page.getByRole("button", { name: "Help" }).click();
  await page.getByRole("menuitem", { name: "About Yggdrasil" }).click();
  const about = page.getByRole("dialog", { name: "About Yggdrasil" });
  await expect(about.getByRole("link", { name: /^[0-9a-f]{12}$/ })).toHaveAttribute(
    "href",
    /\/tree\/[0-9a-f]{40}$/,
  );
  await expectNoViolations(page);
});

test("the theme chosen in the account menu overrides the system's and survives a reload", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await setUpKeys(page);
  const html = page.locator("html");
  await expect(html).not.toHaveAttribute("data-theme", /./);
  const canvas = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement).backgroundColor.replace(/\s/g, ""),
    );
  const light = await canvas();

  await page.getByRole("button", { name: email }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitemradio", { name: "System" })).toBeChecked();
  await menu.getByRole("menuitemradio", { name: "Dark" }).click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  expect(await canvas()).not.toBe(light);
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await expectNoViolations(page);
  // The sweep left the system in dark: back to light, which the dark choice still overrides.
  await page.emulateMedia({ colorScheme: "light" });
  expect(await canvas()).not.toBe(light);

  await page.getByRole("button", { name: email }).click();
  await expect(menu.getByRole("menuitemradio", { name: "Dark" })).toBeChecked();
  await menu.getByRole("menuitemradio", { name: "System" }).click();
  await expect(html).not.toHaveAttribute("data-theme", /./);
  expect(await canvas()).toBe(light);
});

test("key setup, unlock and security pages have no axe violations", async ({ page }) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await setUpKeys(page);
  await accountMenu(page, email, "Security");
  await expect(page.locator('[data-guide="key-slot"]')).toHaveCount(1);
  await expect(page.locator('[data-guide="approve-device"]')).toBeVisible();
  await expectNoViolations(page);

  await accountMenu(page, email, "Lock");
  await expect(page.getByRole("heading", { name: "Unlock your keys" })).toBeVisible();
  await expectNoViolations(page);
  // The new device's side of an approval: its QR code and code.
  await page.getByRole("button", { name: "Approve from another device" }).click();
  await expect(page.locator('[data-guide="approval-code"]')).toBeVisible();
  await expectNoViolations(page);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "I lost my keys: start over" }).click();
  await expect(page.getByRole("alertdialog", { name: "Start over with new keys?" })).toBeVisible();
  await expectNoViolations(page);
});
