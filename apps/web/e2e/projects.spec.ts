import { expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { setUpKeys, signInWithOtp, uniqueEmail } from "./helpers.ts";
import { CHIARA, inviteToSeed, SEED_TITLE, signInSeeded } from "./seeded.ts";

// Seeded accounts sign in here; one at a time (seeded.ts).
test.describe.configure({ mode: "serial" });

const card = (page: Page) =>
  page.locator('[data-guide="project-card"]').filter({ hasText: SEED_TITLE });

test("a seeded member opens the project and sees its decrypted texts and secret", async ({
  page,
}) => {
  await signInSeeded(page, CHIARA);
  const badges = card(page).locator('[data-guide="project-badges"]');
  await expect(badges).toContainText("Active");
  await expect(badges).toContainText("Annotator");
  await expect(badges).toContainText("Site: Bologna");
  await expect(badges).toContainText("Recovery: re-share only");
  // Annotators do not set projects up.
  await expect(card(page).locator('[data-guide="project-setup"]')).toHaveCount(0);

  await card(page).getByRole("link", { name: SEED_TITLE }).click();
  await expect(page.getByRole("heading", { name: SEED_TITLE })).toBeVisible();
  await expect(page.locator('[data-guide="project-protocol"]')).toContainText(
    "Synthetic demo protocol",
  );
  await expect(page.locator('[data-guide="project-notes"]')).toContainText("Seeded by make seed");
  const secret = page.locator('[data-guide="project-secret"]').filter({ hasText: "deid-uid" });
  await expect(secret.locator("code")).toHaveText(/^[0-9a-f]{64}$/);
  await expect(page.locator('[data-guide="log-status"]')).toContainText(
    /\d+ records verified in this browser\. Origin [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}\. Key epoch 1; your app holds 1 key\./,
  );
  await expect(page.locator('[data-guide="log-alert"]')).toHaveCount(0);

  await page.getByRole("tab", { name: "Audit" }).click();
  const audit = page.getByRole("grid", { name: "Audit events" });
  await expect(audit.getByRole("row").filter({ hasText: "project.create" })).toHaveCount(1);
  await expect(audit.getByRole("row").filter({ hasText: "secret.update" })).toHaveCount(1);
  await expectNoViolations(page);

  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(page.locator('[data-guide="project-secret"]')).toBeVisible();
  await expectNoViolations(page);
  // In-app navigation: a reload would ask an untrusted browser to unlock again.
  await page.getByRole("link", { name: "Projects" }).click();
  await expect(card(page)).toBeVisible();
  await expectNoViolations(page);
});

test("a pending invitee sees the invitation and no project data", async ({ page }) => {
  const email = uniqueEmail("invitee");
  const projectId = await inviteToSeed(email);
  await signInWithOtp(page, email);
  await setUpKeys(page);

  const invitation = page.locator('[data-guide="invitation"]').filter({ hasText: SEED_TITLE });
  await expect(invitation).toContainText("Awaiting key");
  await expect(invitation).toContainText("Viewer");
  await expect(page.getByText("You are not a member of any project yet.")).toBeVisible();
  await expect(page.locator('[data-guide="project-card"]')).toHaveCount(0);
  await expectNoViolations(page);

  await page.goto(`/projects/${projectId}`);
  await expect(page.locator('[data-guide="project-not-found"]')).toBeVisible();
  await expect(page.locator('[data-guide="project-protocol"]')).toHaveCount(0);
});
