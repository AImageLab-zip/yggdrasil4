import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { accountMenu, createUser, setUpKeys, signInWithOtp, uniqueEmail } from "./helpers.ts";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectNoViolations(page: Page) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    // Switching schemes starts colour transitions; axe must see the settled colours.
    // A cancelled animation rejects `finished`; it has settled all the same.
    await page.evaluate(() =>
      Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
    );
    // React Aria's visually hidden live announcer keeps "pending" announcements for a few seconds;
    // they point at the button that started them, which may have unmounted since.
    const { violations } = await new AxeBuilder({ page })
      .withTags(WCAG)
      .exclude("[data-live-announcer]")
      .analyze();
    const summary = violations.flatMap((v) =>
      v.nodes.map(
        (n) => `${v.id}: ${n.failureSummary?.split("\n").at(-1)?.trim()} @ ${n.html.slice(0, 120)}`,
      ),
    );
    expect(summary, colorScheme).toEqual([]);
  }
}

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
