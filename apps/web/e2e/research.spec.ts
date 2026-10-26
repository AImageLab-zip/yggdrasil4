/**
 * Research options of a task (spec §6): a patient-level single choice takes known answers and
 * asks the readers' confidence (a 1 to 5 scale of its own). The admin, no assignee, answers in
 * annotation mode: the panel says their answers are known answers, and the server stores a known
 * answer. An annotator answers and rates their confidence: they are shown nothing of the known
 * answer, before or after submitting, while the admin sees it marked in opinions mode.
 */
import { type Browser, expect, type Page, test } from "@playwright/test";
import { ok } from "../../../scripts/seed/client.ts";
import { expectNoViolations } from "./axe.ts";
import { Account, FreshProject } from "./fresh.ts";
import {
  annotating,
  signInWithOtp,
  submitByLeaving,
  uniqueEmail,
  unlockHere,
  unlockWithDeviceKey,
} from "./helpers.ts";

const SCALE = ["Very unsure", "Unsure", "Neither sure nor unsure", "Sure", "Very sure"];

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
      knownAnswers: true,
      config: {
        options: [
          { id: "low", name: "Low" },
          { id: "high", name: "High" },
        ],
      },
    },
    {
      id: "grade-confidence",
      name: "Confidence: Grade",
      type: "ygg.classification.ordinal@1",
      level: "patient",
      confidenceOf: "grade",
      config: { scale: SCALE.map((name, i) => ({ id: String(i + 1), name })) },
    },
  ],
});

test.describe.configure({ mode: "serial" });

let project: FreshProject;
let patientId = "";
let reader: Account;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const created = await FreshProject.createActive("research", MANIFEST, ["Modena"]);
  project = created.project;
  const siteId = created.sites.get("Modena") ?? "";
  ({ patient: patientId } = await project.createSeries(siteId, "GOLD-001", "ct", "ygg.volume@1"));
  reader = await Account.create(uniqueEmail("reader"));
  await project.admit(reader, "annotator");
});

const grade = (page: Page) => page.locator('[data-guide="task-grade"]');
const confidence = (page: Page) => page.locator('[data-guide="task-grade-confidence"]');

async function openItem(browser: Browser, account: Account): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  page.on("pageerror", (error) => {
    throw error;
  });
  await signInWithOtp(page, account.email);
  await unlockWithDeviceKey(page, account.device);
  await page.goto(annotating(`/projects/${project.id}/workspace?item=${patientId}`));
  await unlockHere(page);
  await expect(grade(page)).toBeVisible({ timeout: 30_000 });
  return page;
}

/** The grade annotations `account` is shown by the API. */
async function gradesSeenBy(account: Account) {
  const listed = ok(
    await account.session.api.GET("/v1/projects/{project_id}/annotations", {
      params: { path: { project_id: project.id }, query: { task: "grade" } },
    }),
    "listing annotations",
  );
  return listed.items;
}

let knownId = "";

test("an admin's answer is a known answer", async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await openItem(browser, project.admin);
  await expect(page.locator('[data-guide="known-answers"]')).toContainText("Grade");
  await expectNoViolations(page);
  await grade(page).getByText("High", { exact: true }).click();
  await submitByLeaving(page, { stay: true });
  await page.context().close();
  const [known] = await gradesSeenBy(project.admin);
  expect(known?.reference).toBe(true);
  expect(known?.status).toBe("submitted");
  knownId = known?.id ?? "";
});

test("an annotator answers and rates their confidence, never seeing the known answer", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  expect(await gradesSeenBy(reader)).toEqual([]);
  const page = await openItem(browser, reader);
  await expect(page.locator('[data-guide="known-answers"]')).toHaveCount(0);
  await expect(grade(page).getByRole("radio", { name: "High" })).not.toBeChecked();
  await grade(page).getByText("Low", { exact: true }).click();
  await confidence(page).getByText("Sure", { exact: true }).click();
  await expectNoViolations(page);
  await submitByLeaving(page, { stay: true });
  await page.context().close();

  const seen = await gradesSeenBy(reader);
  expect(seen.map((row) => row.id)).not.toContain(knownId);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.reference ?? false).toBe(false);
  const rated = await project.annotationsOf({ task: "grade-confidence" });
  expect(rated.map(({ payload }) => payload.body)).toEqual([{ level: "4" }]);
  // The known answer is no reading: the reader's completes the item.
  const progress = ok(
    await project.admin.session.api.GET("/v1/projects/{project_id}/annotations/progress", {
      params: { path: { project_id: project.id } },
    }),
    "reading progress",
  );
  const task = progress.tasks.find((entry) => entry.task === "grade");
  expect([task?.completed, task?.byStatus.submitted]).toEqual([1, 2]);
});

test("the admin sees the known answer marked in opinions mode", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await openItem(browser, project.admin);
  await page.locator('[data-guide="exit-annotate"]').click();
  await page.locator('[data-guide="task-mode"]').getByText("Opinions", { exact: true }).click();
  await expect(page.locator('[data-guide="annotation-known-answer"]')).toHaveCount(1, {
    timeout: 30_000,
  });
  await expectNoViolations(page);
  await page.context().close();
});
