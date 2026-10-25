/**
 * The statistics page: a patient-level single choice asks for two readers; two annotators
 * grade three patients (low/low, high/high, high/low). The admin's statistics page shows the
 * dataset's figures with label prevalence, annotated items by site and a split for training; the
 * agreement between annotators (Fleiss' kappa 0.33 over 3 items) and the task's progress, with
 * Cohen's kappa for the pair (0.40) and each annotator's figures behind Details; and the item
 * they disagree on as a hard example linked to the workspace. Charts have a table view, the
 * annotator filter narrows the figures, and axe passes.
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

test("the statistics page shows the agreement of two annotators", async ({ page }) => {
  test.setTimeout(180_000);
  const { project, sites } = await FreshProject.createActive("stats", MANIFEST, ["Modena"]);
  const site = sites.get("Modena") ?? "";
  const first = await Account.create(uniqueEmail("stats-1"));
  const second = await Account.create(uniqueEmail("stats-2"));
  await project.admit(first, "annotator");
  await project.admit(second, "annotator");
  const grades = [
    ["STAT-001", "low", "low"],
    ["STAT-002", "high", "high"],
    ["STAT-003", "high", "low"],
  ] as const;
  for (const [pseudonym, a, b] of grades) {
    const { patient } = await project.createSeries(
      site,
      pseudonym,
      "ct",
      "ygg.volume@1",
      undefined,
      {
        study: { timepoint: "baseline" },
      },
    );
    const target = { kind: "patient", id: patient } as const;
    const type = "ygg.classification.single@1";
    await project.annotate("grade@1", type, target, { body: { choice: a } }, [], first);
    await project.annotate("grade@1", type, target, { body: { choice: b } }, [], second);
  }

  page.on("pageerror", (error) => {
    throw error;
  });
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(`/projects/${project.id}`);
  await page.locator('[data-guide="project-statistics"]').click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/statistics$`));

  // The dataset: three patients, studies and series, by site, modality and timepoint.
  const dataset = page.locator('[data-guide="stats-dataset"]');
  await expect(dataset).toBeVisible({ timeout: 60_000 });
  await expect(dataset.getByText("Patients", { exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-guide="stats-bySite"]').getByText("Modena")).toBeVisible();
  await page
    .locator('[data-guide="stats-bySite"]')
    .getByRole("button", { name: "Show as table" })
    .click();
  const siteTable = page.getByRole("grid", { name: "Patients by site" });
  await expect(siteTable.getByRole("row", { name: /Modena/ })).toContainText("3");

  // Labels: low and high each on two of the three patients; every patient annotated; a split.
  const prevalence = page.getByRole("grid", { name: "Label prevalence: Grade" });
  await expect(prevalence.getByRole("row", { name: /High/ })).toContainText("67%");
  const coverage = page.getByRole("grid", { name: "Annotated items by site" });
  await expect(coverage.getByRole("row", { name: /Modena/ })).toContainText("3 / 3");
  const split = page.getByRole("grid", { name: "Split for training" });
  await expect(split.getByRole("row", { name: /Training/ })).toContainText("2");

  // Agreement between annotators: Fleiss' kappa 0.33 over 3 items, at a glance.
  const summary = page.getByRole("grid", { name: "Agreement between annotators" });
  await expect(summary.getByRole("row", { name: /Grade/ })).toContainText("Fleiss' kappa");
  await expect(summary.getByRole("row", { name: /Grade/ })).toContainText("0.33");

  // The task: done 3 of 3; behind Details, the group's figures and the pair's Cohen's kappa 0.40.
  const task = page.locator('[data-guide="stats-task"]');
  await expect(task.locator('[data-guide="stats-task-progress"]')).toContainText("3 of 3");
  await task.locator('[data-guide="stats-details"] summary').click();
  const group = task.getByRole("grid", { name: "Agreement: Grade" });
  await expect(group.getByRole("row", { name: /Fleiss' kappa/ })).toContainText("0.33");
  await expect(group.getByRole("row", { name: /Fleiss' kappa/ })).toContainText("3");
  const pairs = task.getByRole("grid", { name: "Pairs of annotators: Grade" });
  const pair = pairs.getByRole("row").nth(1);
  await expect(pair).toContainText(first.email);
  await expect(pair).toContainText(second.email);
  await expect(pair).toContainText("0.40");
  await expect(pair).toContainText("67%");
  const readers = task.getByRole("grid", { name: "Annotators: Grade", exact: true });
  await expect(readers.getByRole("row")).toHaveCount(3);

  // The hard example: the patient graded high and low, half and half, linked to the workspace.
  const hard = page.getByRole("grid", { name: "Hard examples: Grade" });
  await expect(hard.getByRole("row")).toHaveCount(2);
  await expect(hard.getByRole("row").nth(1)).toContainText("STAT-003");
  await expect(hard.getByRole("row").nth(1)).toContainText("High 50%");
  await expect(hard.getByRole("link", { name: "STAT-003" })).toHaveAttribute(
    "href",
    new RegExp(`/projects/${project.id}/workspace\\?item=`),
  );
  await expectNoViolations(page);

  // The annotator filter keeps that annotator's own figures and the pairs they are in.
  await page
    .getByRole("button", { name: /Annotator/ })
    .first()
    .click();
  await page.getByRole("option", { name: second.email }).click();
  await expect(readers.getByRole("row")).toHaveCount(2);
  await expect(readers).toContainText(second.email);
  await expect(readers).not.toContainText(first.email);
  await expectNoViolations(page);
});
