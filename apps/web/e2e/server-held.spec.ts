/**
 * Server-encrypted projects need no data password (spec §8): the server holds each member's identity
 * there. What each kind of person sees on a new browser, an admin before and after the second step,
 * somebody who forgot their data password, and someone who is in both kinds of project.
 */
import { type Browser, expect, type Page, test } from "@playwright/test";
import { SEED_PASSWORD } from "../../../scripts/seed/project.ts";
import { expectNoViolations } from "./axe.ts";
import { Account, FreshProject } from "./fresh.ts";
import {
  accountMenu,
  completeWelcome,
  createUser,
  enterEmailCode,
  passedFirstTimeGuides,
  uniqueEmail,
  unlockScreen,
  unlockWithPassword,
} from "./helpers.ts";
import { appCode, picture, secondStepSetUp, useApp } from "./secondStep.ts";

async function fresh(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

/** The emailed code on a new browser; the sign-in page then opens the app by itself. */
async function signIn(page: Page, email: string): Promise<void> {
  passedFirstTimeGuides(email);
  await page.goto("/sign-in");
  await enterEmailCode(page, email);
}

/** The project opens and its texts are read: the member holds its key. */
async function reads(page: Page, project: FreshProject): Promise<void> {
  await page.getByRole("link", { name: project.title }).click();
  await expect(page.locator('[data-guide="project-protocol"]')).toContainText(project.protocol);
}

test("somebody in server-encrypted projects alone signs in with the emailed code, everywhere", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const project = await FreshProject.create("held", { open: true });
  const email = createUser(uniqueEmail("held-annotator"));
  await project.invite(email, "annotator");

  for (const visit of ["first", "second"]) {
    const page = await fresh(browser);
    await signIn(page, email);
    await expect(page).toHaveURL("/");
    if (visit === "first") await completeWelcome(page);
    await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
    await expect(page.locator('[data-guide="key-setup"]')).toHaveCount(0);
    await reads(page, project);
    await page.reload();
    await expect(page.locator('[data-guide="project-protocol"]')).toContainText(project.protocol);
    if (visit === "first") {
      await picture(page, "held-project");
      // The account's pages speak of no data password.
      await page.goto("/account/profile");
      await expect(page.locator('[data-guide="account-tab-devices"]')).toBeVisible();
      await expect(page.locator('[data-guide="account-tab-security"]')).toHaveCount(0);
      await page.goto("/account/security");
      await expect(page.getByText("No data password needed")).toBeVisible();
      await expectNoViolations(page);
    }
    await page.context().close();
  }
});

test("a member who set keys up before, and forgot the data password, gets in without it", async ({
  browser,
}) => {
  const project = await FreshProject.create("forgot", { open: true });
  const person = await Account.create(uniqueEmail("forgot"));
  await project.admit(person, "annotator");
  const page = await fresh(browser);
  await signIn(page, person.email);
  await expect(page).toHaveURL("/");
  await completeWelcome(page);
  await expect(unlockScreen(page)).toHaveCount(0);
  await reads(page, project);
  // Signing out asks nothing either, and leaves nothing behind that another person could open.
  await page.goto("/account/profile");
  await accountMenu(page, person.email, "Sign out");
  await expect(page).toHaveURL("/sign-in");
  await page.context().close();
});

test("in both kinds of project, Not now leaves only the end-to-end encrypted one closed", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const open = await FreshProject.create("both-server", { open: true });
  const closed = await FreshProject.create("both-e2e");
  const person = await Account.create(uniqueEmail("both"));
  await open.admit(person, "annotator");
  await closed.admit(person, "annotator");

  const page = await fresh(browser);
  await signIn(page, person.email);
  await expect(unlockScreen(page)).toBeVisible();
  await expect(page).toHaveURL("/sign-in");
  await expectNoViolations(page);
  await picture(page, "data-password-not-now");
  await page.locator('[data-guide="unlock-later"]').click();
  await expect(page).toHaveURL("/");
  await completeWelcome(page);
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await reads(page, open);

  await page.goto("/");
  await page.getByRole("link", { name: closed.title }).click();
  await expect(unlockScreen(page)).toBeVisible();
  await expect(page.locator('[data-guide="unlock-later"]')).toHaveCount(0);
  await expect(page.locator('[data-guide="project-protocol"]')).toHaveCount(0);
  await picture(page, "e2e-project-closed");
  await unlockWithPassword(page, SEED_PASSWORD);
  await expect(page.locator('[data-guide="project-protocol"]')).toContainText(closed.protocol);
  // The other one is still open, by the server's identity.
  await page.goto("/");
  await reads(page, open);
  await page.context().close();
});

test("an admin keeps the data password until the second step is on, then signs in without it", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const project = await FreshProject.create("admin-moves", { open: true, legacy: true });
  const { email } = project.admin;
  const page = await fresh(browser);
  await signIn(page, email);
  await expect(unlockScreen(page)).toBeVisible();
  await unlockWithPassword(page, SEED_PASSWORD);
  await expect(secondStepSetUp(page)).toBeVisible();
  const { secret } = await useApp(page);
  await completeWelcome(page);
  await reads(page, project);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();

  const other = await fresh(browser);
  await signIn(other, email);
  await other.getByLabel("Code from your authenticator app").fill(appCode(secret));
  await expect(other).toHaveURL("/");
  await expect(unlockScreen(other)).toHaveCount(0);
  await reads(other, project);
  // Admins sign the project's records with that identity too.
  await other.locator('[data-guide="project-members"]').click();
  await expect(other.getByRole("grid", { name: "People in the project" })).toBeVisible();
  await page.context().close();
  await other.context().close();
});

test("an admin who puts the second step off is still asked the data password for their project", async ({
  browser,
}) => {
  const project = await FreshProject.create("admin-later", { open: true, legacy: true });
  const page = await fresh(browser);
  await signIn(page, project.admin.email);
  await page.locator('[data-guide="unlock-later"]').click();
  await secondStepSetUp(page).getByRole("button", { name: "Later" }).click();
  await completeWelcome(page);
  await page.getByRole("link", { name: project.title }).click();
  await expect(unlockScreen(page)).toBeVisible();
  await page.context().close();
});
