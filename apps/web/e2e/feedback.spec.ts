/**
 * "Suggest a change": a member sends feedback from the Help menu on a project's page, with the
 * page attached but never its query string; a superadmin reads it in the console's inbox, sees
 * the prefilled GitHub issue link, keeps the issue's address and closes it.
 */
import { expect, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import { signInAsSuperadmin, signInWithOtp, unlockWithDeviceKey } from "./helpers.ts";

test("a member sends feedback and a superadmin closes it", async ({ page, browser }) => {
  test.slow();
  const project = await FreshProject.create("feedback");
  const { slug } = await project.read();
  const text = `The table should be wider ${Date.now()}`;

  // The member, on the project's page with a query string that must not be sent.
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}?q=Rossi`);
  await expect(page.getByRole("heading", { name: project.title })).toBeVisible();
  await page.locator('[data-guide="guide-button"]').click();
  await page.getByRole("menuitem", { name: "Suggest a change…" }).click();
  const dialog = page.getByRole("dialog", { name: "Suggest a change" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Not encrypted. No patient data.")).toBeVisible();
  const send = dialog.getByRole("button", { name: "Send" });
  await expect(send).toBeDisabled();
  await dialog.getByRole("radio", { name: "Problem" }).click();
  await dialog.getByRole("textbox", { name: "What should change?" }).fill(text);
  await dialog.getByText("What is sent").click();
  const facts = dialog.locator('[data-guide="feedback-context"]');
  await expect(facts).toContainText(`/projects/${project.id}`);
  await expect(facts).toContainText(`${project.title} (${slug})`);
  await expect(facts).not.toContainText("Rossi");
  await expectNoViolations(page);
  await send.click();
  await expect(page.getByText("Thanks, sent")).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // The superadmin's inbox.
  const admin = await (await browser.newContext()).newPage();
  await signInAsSuperadmin(admin);
  const nav = admin.getByRole("link", { name: /^Feedback/ });
  await expect(nav).toContainText(/\d/);
  await nav.click();
  await expect(admin.getByRole("heading", { name: "Feedback" })).toBeVisible();
  const row = admin.locator('[data-guide="console-feedback-row"]', { hasText: text });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Problem");
  await expect(row).toContainText("Erika Tester");
  await row.getByText(text).click();
  const panel = admin.locator('[data-guide="console-feedback-panel"]');
  await expect(panel).toContainText(text);
  await expect(panel).toContainText(`/projects/${project.id}`);
  await expect(panel).not.toContainText("Rossi");
  await expect(panel).toContainText(project.admin.email);

  const issue = new URL(
    (await panel.getByRole("link", { name: "Open as GitHub issue" }).getAttribute("href")) ?? "",
  );
  expect(issue.pathname).toMatch(/\/issues\/new$/);
  expect(issue.searchParams.get("labels")).toBe("feedback");
  expect(issue.searchParams.get("title")).toContain("Problem: The table should be wider");
  // Public by default: no sender, no project, no concrete page (CON-10).
  const body = issue.searchParams.get("body") ?? "";
  for (const hidden of [project.admin.email, "Erika Tester", project.title, project.id]) {
    expect(body).not.toContain(hidden);
  }
  await expectNoViolations(admin);

  const address = "https://github.com/AImageLab-zip/yggdrasil4/issues/1";
  await panel.getByRole("textbox", { name: "Issue address" }).fill(address);
  await panel.getByRole("button", { name: "Link issue" }).click();
  await expect(panel.getByRole("link", { name: address })).toBeVisible();

  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Reopen" })).toBeVisible();
  await expect(row).toHaveCount(0);
  await admin.getByRole("button", { name: /Show$/ }).click();
  await admin.getByRole("option", { name: "Closed" }).click();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Closed");
});
