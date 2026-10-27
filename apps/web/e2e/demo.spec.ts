/**
 * Demo projects (spec §9): an open project its admins make a demo, which every demo account
 * visits without being a member. The visitor sees the project and its items, annotates in its
 * tab's memory only (nothing reaches the server), and asks to join; the admins see the request.
 */
import { expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { Account, FreshProject } from "./fresh.ts";
import {
  annotate,
  operatorSql,
  signInWithOtp,
  uniqueEmail,
  unlockHere,
  unlockWithDeviceKey,
} from "./helpers.ts";
import { OPEN_SEED_TITLE, signInSeeded, VISITOR } from "./seeded.ts";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "ct",
      plugin: "ygg.volume@1",
      name: "CT",
      formats: ["dicom"],
      deid: { profile: "ps3.15-basic", options: [] },
      layout: "mpr",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "note",
      name: "Note",
      type: "ygg.value.text@1",
      level: "patient",
      config: { maxLength: 200 },
    },
  ],
  settings: { submission: "auto" },
});

const field = (page: Page) =>
  page.locator('[data-guide="task-note"]').getByRole("textbox", { name: "Note" });

test("a demo account visits a demo project, annotates in memory and asks to join", async ({
  page,
}) => {
  const { project, sites } = await FreshProject.createActive("demo", MANIFEST, ["Modena"], {
    open: true,
  });
  const made = await project.admin.session.api.PUT("/v1/projects/{project_id}/demo", {
    params: { path: { project_id: project.id } },
    body: { demo: true },
  });
  expect(made.response.status).toBe(200);
  const { patient } = await project.createSeries(
    sites.get("Modena") ?? "",
    "DEMO-001",
    "ct",
    "ygg.volume@1",
  );

  const visitor = await Account.create(uniqueEmail("visitor"));
  operatorSql("UPDATE users SET tier = 'demo' WHERE email = %s", [visitor.email]);
  await signInWithOtp(page, visitor.email);
  await unlockWithDeviceKey(page, visitor.device);

  // Listed among the projects, as a visitor of a demo.
  const card = page.getByRole("link", { name: project.title });
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.getByRole("heading", { name: project.title })).toBeVisible();
  await expect(page.locator('[data-guide="project-demo"]')).toHaveText("Demo");
  await expect(page.locator('[data-guide="project-role"]')).toHaveText("Visitor");
  await expect(page.locator('[data-guide="project-members"]')).toHaveCount(0);
  await expect(page.locator('[data-guide="tab-audit"]')).toHaveCount(0);
  await expectNoViolations(page);

  // The workspace: the item opens, and what the visitor writes stays in the tab.
  await page.goto(`/projects/${project.id}/workspace?item=${patient}`);
  await unlockHere(page);
  await expect(page.locator('[data-guide="demo-banner"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-guide="task-note"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-guide="sync-state"]')).toHaveCount(0);
  await annotate(page);
  await field(page).fill("tried in the demo");
  await expect(field(page)).toHaveValue("tried in the demo");
  await expectNoViolations(page);
  // Past the session's save delay, still nothing on the server.
  await page.waitForTimeout(5000);
  expect(await project.annotationsOf({ task: "note" })).toEqual([]);

  // Asking to join: the request reaches the admins.
  await page.locator('[data-guide="project-join-request"]').click();
  await expect(page.locator('[data-guide="project-join-requested"]')).toBeVisible();
  const requests = await project.admin.session.api.GET("/v1/projects/{project_id}/join-requests", {
    params: { path: { project_id: project.id } },
  });
  expect(requests.data?.map((request) => request.email)).toEqual([visitor.email]);

  // A reload forgets what the visitor wrote.
  await page.reload();
  await unlockHere(page);
  await expect(field(page)).toBeVisible({ timeout: 30_000 });
  await expect(field(page)).toHaveValue("");
});

test("the seeded demo account visits the seeded open demo project", async ({ page }) => {
  await signInSeeded(page, VISITOR);
  await page.getByRole("link", { name: OPEN_SEED_TITLE }).click();
  await expect(page.getByRole("heading", { name: OPEN_SEED_TITLE })).toBeVisible();
  await expect(page.locator('[data-guide="project-demo"]')).toHaveText("Demo");
  await expect(page.locator('[data-guide="project-role"]')).toHaveText("Visitor");

  // The worklist decrypts the seeded patients with the key the visit seals.
  await page.locator('[data-guide="project-workspace"]').click();
  const tree = page.locator('[data-guide="worklist-tree"]');
  await expect(tree.getByRole("row", { name: /OPEN-001/ })).toBeVisible({ timeout: 30_000 });
  await expect(tree.getByRole("row", { name: /OPEN-002/ })).toBeVisible();
  await expect(page.locator('[data-guide="worklist-unreadable"]')).toHaveCount(0);
  await expect(page.locator('[data-guide="demo-banner"]')).toBeVisible();
});
