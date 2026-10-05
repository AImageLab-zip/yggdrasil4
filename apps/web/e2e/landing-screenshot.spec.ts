/**
 * The landing page's hero screenshot (WP-35, spec §16: "a real screenshot of the viewer"): the
 * seeded admin's workspace with the synthetic CT volume in the MPR layout. It writes
 * `apps/landing/public/screenshots/viewer.jpg` and only runs when asked:
 *
 *   YGG_LANDING_SCREENSHOT=1 pnpm --filter @yggdrasil/web exec playwright test landing-screenshot
 */
import { expect, test } from "@playwright/test";
import { ADA, SEED_TITLE, signInSeeded } from "./seeded.ts";

const OUTPUT = new URL("../../landing/public/screenshots/viewer.jpg", import.meta.url).pathname;

test.skip(!process.env.YGG_LANDING_SCREENSHOT, "set YGG_LANDING_SCREENSHOT=1 to refresh the image");

test.use({ viewport: { width: 1600, height: 1000 }, colorScheme: "dark" });

test("the landing page's viewer screenshot", async ({ page }) => {
  test.setTimeout(120_000);
  await signInSeeded(page, ADA);
  await page.getByRole("link", { name: SEED_TITLE }).first().click();
  await page.locator('[data-guide="project-workspace"]').click();
  await expect(page.locator('[data-guide="worklist-tree"]')).toBeVisible();
  for (const kind of ["patient", "study"]) {
    const collapsed = page.locator(`[data-guide="worklist-${kind}"][aria-expanded="false"]`);
    while ((await collapsed.count()) > 0) await collapsed.first().getByRole("button").click();
  }
  await page.locator('[data-guide="worklist-series"]').filter({ hasText: /CT/ }).first().click();
  await expect(page.locator('[data-guide="volume-viewer"]')).toHaveAttribute(
    "data-loaded",
    "true",
    {
      timeout: 60_000,
    },
  );
  // The first-run tour offer is for people, not for the picture.
  const dismiss = page.getByRole("button", { name: "No thanks" });
  if (await dismiss.isVisible()) await dismiss.click();
  // No pointer over the views, so no hover outline is drawn.
  await page.mouse.move(0, 0);
  await page.screenshot({ path: OUTPUT, type: "jpeg", quality: 82 });
});
