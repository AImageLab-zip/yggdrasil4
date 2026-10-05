import { readFileSync } from "node:fs";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import {
  addVirtualAuthenticator,
  createUser,
  signInWithOtp,
  uniqueEmail,
  unlockWithRecoveryCode,
} from "./helpers.ts";

// The superadmin console (WP-33): a superadmin signs in with a passkey and acts on fresh projects,
// so the seed project is never touched.

const MANIFEST = readFileSync(
  new URL("../../../scripts/seed/manifest.json", import.meta.url),
  "utf8",
);

/** A new superadmin with a passkey session, on the console's projects table. */
async function signInAsSuperadmin(page: Page): Promise<string> {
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

/** The projects table filtered down to `title`. */
async function findProject(page: Page, title: string) {
  await page.getByRole("searchbox", { name: "Filter by title or slug" }).fill(title);
  return page.locator('[data-guide="console-project-row"]', { hasText: title });
}

async function openProject(page: Page, title: string): Promise<void> {
  await page.goto("/admin/projects");
  const row = await findProject(page, title);
  await expect(row).toHaveCount(1);
  await row.getByRole("link", { name: title }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
}

/** A member's browser, signed in and unlocked, on the project's page. */
async function memberPage(browser: Browser, project: FreshProject): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode, { trust: true });
  await page.goto(`/projects/${project.id}`);
  await expect(page.getByRole("heading", { name: project.title })).toBeVisible();
  return page;
}

test("a superadmin sets a project read-only and its members can no longer upload", async ({
  page,
  browser,
}) => {
  test.slow();
  const { project, sites } = await FreshProject.createActive("readonly", MANIFEST, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  await project.createSeries(site, "E2E-RO-1", "ct", "ygg.volume@1");

  const member = await memberPage(browser, project);
  await expect(member.locator('[data-guide="project-upload"]')).toBeVisible();

  await signInAsSuperadmin(page);
  await openProject(page, project.title);
  await expect(page.locator('[data-guide="console-counts"]')).toContainText("Patients1");
  await page.getByRole("button", { name: "Set read-only" }).click();
  const dialog = page.getByRole("dialog", { name: "Set this project read-only?" });
  await dialog.getByRole("button", { name: "Set read-only" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.locator('[data-guide="console-project"] [data-guide="project-status"]'),
  ).toHaveText("Read-only");
  await expect(page.getByRole("button", { name: "Make active" })).toBeVisible();

  // The server refuses data writes, and the member's app no longer offers uploads.
  await expect(project.createSeries(site, "E2E-RO-2", "ct", "ygg.volume@1")).rejects.toThrow(
    /409.*project-status/,
  );
  await member.reload();
  await expect(member.locator('[data-guide="project-status"]')).toHaveText("Read-only");
  await expect(member.locator('[data-guide="project-upload"]')).toHaveCount(0);
  await member.goto(`/projects/${project.id}/upload`);
  await expect(member.getByText("You cannot upload to this project")).toBeVisible();

  // The change is in the project's audit chain, by the superadmin.
  await page.getByRole("tab", { name: "Audit log" }).click();
  await expect(
    page.locator('[data-guide="console-audit-row"]', { hasText: "project.read-only" }),
  ).toHaveCount(1);
  await member.context().close();
});

test("deleting a project crypto-shreds it and removes it from the table", async ({ page }) => {
  test.slow();
  const project = await FreshProject.create("delete");
  await signInAsSuperadmin(page);
  await openProject(page, project.title);

  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete this project?" });
  const confirm = dialog.getByRole("button", { name: "Delete project" });
  await expect(confirm).toBeDisabled();
  // FreshProject names a project `E2E <label> <suffix>` with the slug `e2e-<label>-<suffix>`.
  const slug = project.title.toLowerCase().replaceAll(" ", "-");
  await dialog.getByRole("textbox").fill(`${slug}x`);
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("textbox").fill(slug);
  await confirm.click();

  await expect(page).toHaveURL("/admin/projects");
  await expect(page.getByText("Project deleted.")).toBeVisible();
  await expect(await findProject(page, project.title)).toHaveCount(0);
  await expect(page.getByText("No projects match.")).toBeVisible();
  await page.reload();
  await expect(await findProject(page, project.title)).toHaveCount(0);

  // The instance chain lists newest first.
  await page.goto("/admin/audit");
  await expect(
    page.locator('[data-guide="console-audit-row"]', { hasText: "project.delete" }).first(),
  ).toBeVisible();
});

test("console pages have no axe violations", async ({ page }) => {
  test.setTimeout(120_000);
  const { project, sites } = await FreshProject.createActive("console", MANIFEST, ["Modena"]);
  await project.createSeries(sites.get("Modena") ?? "", "E2E-A11Y-1", "ct", "ygg.volume@1");
  await signInAsSuperadmin(page);
  await expect(page.locator('[data-guide="console-project-row"]').first()).toBeVisible();
  // The E2E database holds every earlier run's projects: check a short table.
  await expect(await findProject(page, project.title)).toHaveCount(1);
  await expectNoViolations(page);

  await openProject(page, project.title);
  await expect(page.locator('[data-guide="console-chart-uploads"]')).toBeVisible();
  await expectNoViolations(page);
  await page.locator('[data-guide="console-chart-uploads"]').getByRole("slider").focus();
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("button", { name: "Show as table" }).first().click();
  await expectNoViolations(page);
  for (const tab of ["Members", "Processors and jobs", "Audit log"]) {
    await page.getByRole("tab", { name: tab }).click();
    await expect(page.getByRole("tabpanel")).toBeVisible();
    await expectNoViolations(page);
  }

  await page.getByRole("button", { name: "Quotas" }).click();
  await expect(page.getByRole("dialog", { name: "Change quotas" })).toBeVisible();
  await expectNoViolations(page);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("alertdialog", { name: "Delete this project?" })).toBeVisible();
  await expectNoViolations(page);
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("link", { name: "Instance health" }).click();
  await expect(page.locator('[data-guide="console-health-status"]')).toBeVisible();
  await expectNoViolations(page);

  await page.getByRole("link", { name: "Audit log" }).click();
  await expect(page.locator('[data-guide="console-audit-row"]').first()).toBeVisible();
  await expectNoViolations(page);
});

test("quotas change from the console", async ({ page }) => {
  const project = await FreshProject.create("quotas");
  await signInAsSuperadmin(page);
  await openProject(page, project.title);
  await page.getByRole("button", { name: "Quotas" }).click();
  const dialog = page.getByRole("dialog", { name: "Change quotas" });
  await dialog.getByRole("textbox", { name: "Members" }).fill("3");
  await dialog.getByRole("button", { name: "Save quotas" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-guide="console-quotas-usage"]')).toContainText("1 of 3");
});

test("non-superadmins are sent away from the console", async ({ page }) => {
  const email = createUser(uniqueEmail());
  await signInWithOtp(page, email);
  await page.goto("/admin/projects");
  await expect(page).toHaveURL("/");
  await expect(page.locator('[data-guide="nav-console"]')).toHaveCount(0);
});
