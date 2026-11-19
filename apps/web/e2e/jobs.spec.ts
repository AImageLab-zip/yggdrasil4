/**
 * The jobs list: pages of jobs from the server, newest first, with "Show older jobs";
 * filters by status, processor and creation date applied by the server; and each job's targets
 * named by the decrypted pseudonym, study and series, never by IDs.
 */
import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { expectNoViolations } from "./axe.ts";
import { type E2eDescriptor, FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithDeviceKey } from "./helpers.ts";

const root = new URL("../../..", import.meta.url).pathname;
const DESCRIPTOR = JSON.parse(
  readFileSync(`${root}sdk/python-processor/examples/threshold/descriptor.json`, "utf8"),
) as E2eDescriptor;

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "ct",
      plugin: "ygg.volume@1",
      name: "CT",
      formats: ["dicom"],
      deid: { profile: "ps3.15-basic", options: ["clean-descriptors"] },
      layout: "mpr",
    },
  ],
  tasks: [
    {
      id: "bone",
      name: "Bone",
      type: "ygg.segmentation.labelmap@1",
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "foreground", name: "Bone", color: "#E5484D" }] },
    },
  ],
  processors: [
    {
      id: "threshold",
      trigger: "manual",
      access: "per-job",
      outputs: [{ output: "mask", task: "bone" }],
    },
  ],
});

/** Jobs created; a page of the list holds 25 (`JOB_PAGE`). */
const JOBS = 27;
const CANCELLED = 3;

async function choose(page: Page, select: string, option: string) {
  await page.locator(`[data-guide="${select}"]`).getByRole("button").click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("jobs list: pages of older jobs, filters, and targets by pseudonym", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { project, sites } = await FreshProject.createActive("jobs", MANIFEST, ["Modena"]);
  await project.registerProcessor("threshold", DESCRIPTOR);
  const site = sites.get("Modena") ?? "";
  const first = await project.createSeries(site, "JOB-001", "ct", "ygg.volume@1");
  const second = await project.createSeries(site, "JOB-002", "ct", "ygg.volume@1");
  // Alternating series, oldest first: the newest job is on JOB-002.
  const ids: string[] = [];
  for (let i = 0; i < JOBS; i++) {
    ids.push(await project.createJob(i % 2 === 0 ? second.series : first.series));
  }
  const { api } = project.admin.session;
  for (const id of ids.slice(0, CANCELLED)) {
    const cancelled = await api.POST("/v1/projects/{project_id}/jobs/{job_id}:cancel", {
      params: { path: { project_id: project.id, job_id: id } },
    });
    expect(cancelled.response.status).toBe(200);
  }

  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.getByRole("link", { name: project.title }).click();
  await page.locator('[data-guide="project-processors"]').click();
  await page.locator('[data-guide="processors-view-jobs"]').click();
  const rows = page.locator('[data-guide="job-row"]');

  await test.step("the newest page first, then older jobs on request", async () => {
    await expect(rows).toHaveCount(25);
    await expect(rows.first()).toHaveAttribute("data-job", ids.at(-1) ?? "");
    // Targets by the decrypted pseudonym, study and series (the series' modality here).
    await expect(rows.first().locator('[data-guide="job-target"]')).toHaveText(
      "JOB-002 › Study 1 › ct",
    );
    await expect(rows.nth(1).locator('[data-guide="job-target-patient"]')).toHaveText("JOB-001");
    await expect(page.locator('[data-guide="jobs-panel"]')).not.toContainText(second.series);
    await expectNoViolations(page);
    await page.locator('[data-guide="jobs-older"]').click();
    await expect(rows).toHaveCount(JOBS);
    await expect(rows.last()).toHaveAttribute("data-job", ids[0] ?? "");
    await expect(page.locator('[data-guide="jobs-older"]')).toHaveCount(0);
  });

  await test.step("filter by status and processor", async () => {
    await choose(page, "jobs-filter-status", "Cancelled");
    await expect(rows).toHaveCount(CANCELLED);
    for (const status of await rows.locator('[data-guide="job-status"]').all()) {
      await expect(status).toHaveText("Cancelled");
    }
    await expect(page.locator('[data-guide="jobs-older"]')).toHaveCount(0);
    // The open ones fit one page.
    await choose(page, "jobs-filter-status", "Open (not ended)");
    await expect(rows).toHaveCount(JOBS - CANCELLED);
    await expect(rows.locator('[data-status="cancelled"]')).toHaveCount(0);
    await expect(page.locator('[data-guide="jobs-older"]')).toHaveCount(0);
    await choose(page, "jobs-filter-status", "Any status");
    await choose(page, "jobs-filter-processor", "Threshold segmentation (threshold)");
    await expect(rows).toHaveCount(25);
    await expect(page.locator('[data-guide="jobs-older"]')).toBeVisible();
    await expectNoViolations(page);
  });

  await test.step("filter by creation date", async () => {
    // Back to the unfiltered list, with the pages already loaded.
    await page.locator('[data-guide="jobs-filter-clear"]').click();
    await expect(rows).toHaveCount(JOBS);
    const tomorrow = new Date(Date.now() + 86_400_000);
    const day = (date: Date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    await page.locator('[data-guide="jobs-filter-from"] input').fill(day(tomorrow));
    await expect(page.locator('[data-guide="jobs-empty"]')).toHaveText(
      /No job matches the filters/,
    );
    await page.locator('[data-guide="jobs-filter-from"] input').fill(day(new Date()));
    await page.locator('[data-guide="jobs-filter-to"] input').fill(day(new Date()));
    await expect(rows).toHaveCount(25);
  });

  expect(errors).toEqual([]);
});
