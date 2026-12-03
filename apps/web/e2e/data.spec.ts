/**
 * The project's Data page: the patients in the worklist inside the project's pages (the rail
 * stays), a patient's series as tiles with their thumbnails, a series opening in the workspace
 * and the workspace's way back to the same patient; "Continue" opening the reader's next item in
 * annotation mode; and, on a narrow window, the list alone, a series opening at once.
 */
import { expect, type Page, test } from "@playwright/test";
import { ORIENTATION_PNG, orientationPng } from "../../../scripts/seed/synthetic.ts";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockHere, unlockWithDeviceKey } from "./helpers.ts";
import { LOCAL_SERVICES_ARGS } from "./viewer.ts";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "photo",
      plugin: "ygg.image2d@1",
      name: "Dermoscopy",
      formats: ["png"],
      deid: { profile: "strip-metadata" },
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "benign",
      name: "Benign",
      type: "ygg.classification.single@1",
      level: "series",
      modality: "photo",
      config: {
        options: [
          { id: "yes", name: "Yes" },
          { id: "no", name: "No" },
        ],
      },
    },
  ],
});

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });

const { width, height } = ORIENTATION_PNG;

/** A project with three patients, each a series of one PNG and its thumbnail. */
async function dataProject() {
  const { project, sites } = await FreshProject.createActive("data", MANIFEST, ["Modena"]);
  const series: string[] = [];
  for (const pseudonym of ["DERM-001", "DERM-002", "DERM-003"]) {
    const created = await project.createSeries(
      sites.get("Modena") ?? "",
      pseudonym,
      "photo",
      "ygg.image2d@1",
    );
    await project.uploadAsset(created.series, orientationPng(), {
      kind: "asset",
      format: "png",
      mediaType: "image/png",
      image: { width, height },
    });
    await project.uploadAsset(
      created.series,
      orientationPng(),
      { kind: "asset", format: "thumbnail", mediaType: "image/png" },
      "thumbnail",
    );
    series.push(created.series);
  }
  return { project, series };
}

async function signIn(page: Page, project: FreshProject) {
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
}

test("the Data page lists the patients, shows a patient's series and opens one in the workspace", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { project, series } = await dataProject();
  await signIn(page, project);
  await page.goto(`/projects/${project.id}`);
  await unlockHere(page);

  await test.step("the rail's Data opens the page inside the project's pages", async () => {
    await page.locator('[data-guide="nav-data"]').click();
    await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/data$`));
    await expect(page.locator('[data-guide="nav-data"]')).toBeVisible();
    await expect(page.locator('[data-guide="data-page"]')).toContainText("3 patients · 3 series");
    const list = page.locator('[data-guide="data-worklist"]');
    for (const pseudonym of ["DERM-001", "DERM-002", "DERM-003"]) {
      await expect(list.getByText(pseudonym)).toBeVisible();
    }
    await expect(page.locator('[data-guide="data-patient"]')).toContainText("Pick a patient");
    await expectNoViolations(page);
  });

  await test.step("a patient picked shows its series as tiles, with their thumbnails", async () => {
    await page.locator('[data-guide="data-worklist"]').getByText("DERM-002").click();
    await expect(page).toHaveURL(/[?&]item=/);
    const pane = page.locator('[data-guide="data-patient"]');
    await expect(pane.getByRole("heading", { name: "DERM-002" })).toBeVisible();
    await expect(pane).toContainText("1 study");
    const tile = pane.locator('[data-guide="patient-overview-series"]');
    await expect(tile).toHaveCount(1);
    await expect(tile.locator('[data-guide="patient-overview-thumbnail"]')).toBeVisible();
    await expectNoViolations(page);
  });

  await test.step("a tile opens the series in the workspace; its project icon comes back here", async () => {
    await page.locator('[data-guide="patient-overview-series"]').click();
    await expect(page).toHaveURL(new RegExp(`/workspace\\?item=${series[1]}`));
    await expect(page.locator('[data-guide="stack-viewer"]')).toHaveAttribute(
      "data-state",
      "ready",
      { timeout: 30_000 },
    );
    await page.locator('[data-guide="workspace-project"]').click();
    await expect(page).toHaveURL(new RegExp(`/data\\?item=${series[1]}`));
    await expect(
      page.locator('[data-guide="data-patient"]').getByRole("heading", { name: "DERM-002" }),
    ).toBeVisible();
  });

  await test.step("Continue opens the next item of the queue, in annotation mode", async () => {
    await page.locator('[data-guide="data-continue"]').click();
    await expect(page).toHaveURL(/\/workspace\?.*mode=annotate/);
    const url = new URL(page.url());
    expect(series).toContain(url.searchParams.get("item"));
  });
});

test("on a narrow window the Data page is the list, and a series opens at once", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 700, height: 900 });
  const { project, series } = await dataProject();
  await signIn(page, project);
  await page.goto(`/projects/${project.id}/data`);
  await unlockHere(page);
  const list = page.locator('[data-guide="data-worklist"]');
  await expect(list.getByText("DERM-003")).toBeVisible();
  await expect(page.locator('[data-guide="data-patient"]')).toHaveCount(0);
  await list.getByText("DERM-003").click();
  await list.getByText("Dermoscopy").click();
  await expect(page).toHaveURL(new RegExp(`/workspace\\?item=${series[2]}`));
});
