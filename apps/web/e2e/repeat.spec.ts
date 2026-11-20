/**
 * Hidden repeat items (spec §6, manifest `repeat`): a patient-level single choice repeats every
 * item, one other item later. The reader answers the first patient and, from "Next item", the
 * second; "Next item" then brings the first back for a second reading: its answer is not shown,
 * the reader answers again, and the server keeps both readings. The confidence task rating the
 * grade is asked again with it, as a second reading of its own. Reloading keeps the second
 * reading on screen; opening the item from the worklist shows the first again.
 */
import { type Browser, expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { Account, FreshProject } from "./fresh.ts";
import {
  annotating,
  expectSynced,
  signInWithOtp,
  uniqueEmail,
  unlockHere,
  unlockWithDeviceKey,
} from "./helpers.ts";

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
      repeat: { percent: 100, after: 1 },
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
      config: {
        scale: [
          { id: "unsure", name: "Unsure" },
          { id: "sure", name: "Sure" },
        ],
      },
    },
  ],
});

test.describe.configure({ mode: "serial" });

let project: FreshProject;
const patients: string[] = [];
/** Each patient's series: Next item opens a patient-level item on its first series. */
const seriesOf = new Map<string, string>();
let reader: Account;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const created = await FreshProject.createActive("repeat", MANIFEST, ["Modena"]);
  project = created.project;
  const siteId = created.sites.get("Modena") ?? "";
  for (const pseudonym of ["REP-001", "REP-002"]) {
    const { patient, series } = await project.createSeries(siteId, pseudonym, "ct", "ygg.volume@1");
    patients.push(patient);
    seriesOf.set(patient, series);
  }
  reader = await Account.create(uniqueEmail("reader"));
  await project.admit(reader, "annotator");
});

const grade = (page: Page) => page.locator('[data-guide="task-grade"]');
const option = (page: Page, name: string) => grade(page).getByRole("radio", { name });
const confidence = (page: Page) => page.locator('[data-guide="task-grade-confidence"]');

async function openItem(browser: Browser, patient: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  page.on("pageerror", (error) => {
    throw error;
  });
  await signInWithOtp(page, reader.email);
  await unlockWithDeviceKey(page, reader.device);
  await page.goto(annotating(`/projects/${project.id}/workspace?item=${patient}`));
  await unlockHere(page);
  await expect(grade(page)).toBeVisible({ timeout: 30_000 });
  return page;
}

async function next(page: Page): Promise<void> {
  await expectSynced(page);
  await page.locator('[data-guide="next-item"]').click();
}

test("an item comes back for a second reading that does not show the first", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const [first = "", second = ""] = patients;
  const page = await openItem(browser, first);
  await grade(page).getByText("Low", { exact: true }).click();
  await confidence(page).getByText("Unsure", { exact: true }).click();
  await next(page);
  await expect(page).toHaveURL(new RegExp(`item=${seriesOf.get(second)}`));
  await expect(option(page, "High")).not.toBeChecked();
  await grade(page).getByText("High", { exact: true }).click();
  await next(page);

  // The first patient again, unanswered: its first reading stays off screen.
  await expect(page).toHaveURL(new RegExp(`item=${seriesOf.get(first)}`));
  await expect(grade(page)).toBeVisible({ timeout: 30_000 });
  await expect(option(page, "Low")).not.toBeChecked();
  await expect(option(page, "High")).not.toBeChecked();
  // The confidence question is asked again, unanswered.
  await expect(confidence(page).getByRole("radio", { name: "Unsure" })).not.toBeChecked();
  await expectNoViolations(page);
  await grade(page).getByText("High", { exact: true }).click();
  await confidence(page).getByText("Sure", { exact: true }).click();
  await expectSynced(page);

  const rows = await project.annotationsOf({ task: "grade" });
  const readings = rows
    .filter(({ row }) => row.target.id === first)
    .map(({ row, payload }) => [row.reading ?? 1, payload.body])
    .sort();
  expect(readings).toEqual([
    [1, { choice: "low" }],
    [2, { choice: "high" }],
  ]);
  const rated = (await project.annotationsOf({ task: "grade-confidence" }))
    .filter(({ row }) => row.target.id === first)
    .map(({ row }) => row.reading ?? 1)
    .sort();
  expect(rated).toEqual([1, 2]);

  // A reload keeps the second reading on screen.
  await page.reload();
  await unlockHere(page);
  await expect(option(page, "High")).toBeChecked({ timeout: 30_000 });
  // Opened from the worklist, the item shows the first reading.
  await page.goto(annotating(`/projects/${project.id}/workspace?item=${first}`));
  await unlockHere(page);
  await expect(option(page, "Low")).toBeChecked({ timeout: 30_000 });
  await page.context().close();
});
