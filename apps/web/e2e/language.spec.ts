/**
 * The interface language (WP-80): the browser's language until the account chooses one; the
 * account's choice follows it across reloads and to its other browsers.
 */
import { expect, test } from "@playwright/test";
import { createUser, setUpKeys, signInWithOtp, uniqueEmail } from "./helpers.ts";

test.describe("an Italian browser", () => {
  test.use({ locale: "it-IT" });

  test("starts in Italian and switches on the sign-in page", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(page.getByRole("heading", { name: "Accedi" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "it");

    await page.getByRole("button", { name: "Cambia la lingua in English" }).click();

    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  });
});

test("the account keeps its language across reloads and browsers", async ({ page, browser }) => {
  const email = createUser(uniqueEmail("lingua"));
  await signInWithOtp(page, email);
  await setUpKeys(page);

  await page.getByRole("button", { name: email }).click();
  await page.getByRole("menuitem", { name: "Change the language to Italiano" }).click();

  await expect(page.getByRole("heading", { name: "Progetti" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "it");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Progetti" })).toBeVisible();

  // Another browser of the account, asking for English: the account's choice wins once signed in.
  const other = await browser.newContext({ locale: "en-US" });
  try {
    const second = await other.newPage();
    await signInWithOtp(second, email);
    // This browser holds no key of the account: it asks to unlock them, in Italian.
    await expect(second.getByRole("heading", { name: "Sblocca le tue chiavi" })).toBeVisible();
    // And back to English from there.
    await second.getByRole("button", { name: email }).click();
    await second.getByRole("menuitem", { name: "Cambia la lingua in English" }).click();
    await expect(second.getByRole("heading", { name: "Unlock your keys" })).toBeVisible();
  } finally {
    await other.close();
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
});
