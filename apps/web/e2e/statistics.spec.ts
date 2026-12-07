/**
 * The statistics page (since 1.68.0: nothing is computed in the browser). A patient-level single
 * choice asks for two readers; two annotators grade three patients. The admin's Progress tab shows
 * the task's progress, every reader with their submissions and the last 30 days, from the
 * server's counts; an annotator's shows their own work only. The Reports tab opens a new release
 * with the statistics report among its formats (the report itself is the export worker's, tested
 * in the SDK). Axe passes on both tabs.
 */
import { expect, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { Account, FreshProject } from "./fresh.ts";
import { signInWithOtp, uniqueEmail, unlockWithDeviceKey } from "./helpers.ts";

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
      id: "grade",
      name: "Grade",
      type: "ygg.classification.single@1",
      level: "patient",
      required: true,
      readers: 2,
      config: {
        options: [
          { id: "low", name: "Low" },
          { id: "high", name: "High" },
        ],
      },
    },
  ],
});

test("the statistics page shows progress from the server and opens a report", async ({ page }) => {
  test.setTimeout(180_000);
  const { project, sites } = await FreshProject.createActive("stats", MANIFEST, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const first = await Account.create(uniqueEmail("stats-1"));
  const second = await Account.create(uniqueEmail("stats-2"));
  await project.admit(first, "annotator");
  await project.admit(second, "annotator");
  const type = "ygg.classification.single@1";
  for (const [pseudonym, a, b] of [
    ["STAT-001", "low", "low"],
    ["STAT-002", "high", "high"],
    ["STAT-003", "high", "low"],
  ] as const) {
    const { patient } = await project.createSeries(
      site,
      pseudonym,
      "ct",
      "ygg.volume@1",
      undefined,
      { study: { timepoint: "baseline" } },
    );
    const target = { kind: "patient", id: patient } as const;
    await project.annotate("grade@1", type, target, { body: { choice: a } }, [], first);
    await project.annotate("grade@1", type, target, { body: { choice: b } }, [], second);
  }

  page.on("pageerror", (error) => {
    throw error;
  });

  await test.step("the admin sees every reader's progress", async () => {
    await signInWithOtp(page, project.admin.email);
    await unlockWithDeviceKey(page, project.admin.device);
    await page.goto(`/projects/${project.id}`);
    await page.locator('[data-guide="project-statistics"]').click();
    await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/statistics$`));
    const progress = page.locator('[data-guide="stats-progress"]');
    await expect(progress).toBeVisible({ timeout: 60_000 });
    const readers = progress.locator('[data-guide="project-reader"]');
    await expect(readers).toHaveCount(2);
    for (const row of await readers.all()) {
      await expect(row.locator('[data-guide="project-reader-submitted"]')).toHaveText("3");
    }
    await expect(page.locator('[data-guide="stats-days-bars"] li')).toHaveCount(30);
    await expect(page.locator('[data-guide="stats-own-only"]')).toHaveCount(0);
    await expectNoViolations(page);
  });

  await test.step("a report is a new release with the statistics report", async () => {
    await page.locator('[data-guide="stats-tab-reports"]').click();
    await expect(page).toHaveURL(/tab=reports/);
    await expectNoViolations(page);
    await page.locator('[data-guide="stats-new-report"]').click();
    await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/releases\\?report=true`));
  });
});

test("an annotator's statistics show their own work only", async ({ page }) => {
  test.setTimeout(120_000);
  const { project, sites } = await FreshProject.createActive("stats-own", MANIFEST, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const first = await Account.create(uniqueEmail("stats-own-1"));
  const second = await Account.create(uniqueEmail("stats-own-2"));
  await project.admit(first, "annotator");
  await project.admit(second, "annotator");
  const { patient } = await project.createSeries(site, "OWN-001", "ct", "ygg.volume@1", undefined, {
    study: { timepoint: "baseline" },
  });
  const target = { kind: "patient", id: patient } as const;
  const type = "ygg.classification.single@1";
  await project.annotate("grade@1", type, target, { body: { choice: "low" } }, [], first);
  await project.annotate("grade@1", type, target, { body: { choice: "high" } }, [], second);

  await signInWithOtp(page, first.email);
  await unlockWithDeviceKey(page, first.device);
  await page.goto(`/projects/${project.id}/statistics`);
  await expect(page.locator('[data-guide="stats-own-only"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-guide="project-reader"]')).toHaveCount(0);
  await page.locator('[data-guide="stats-tab-reports"]').click();
  await expect(page.locator('[data-guide="stats-new-report"]')).toHaveCount(0);
  await expectNoViolations(page);
});
