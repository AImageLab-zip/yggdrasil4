/**
 * Region-level tasks (WP-55, spec §6): a box task and a required classification whose `regionOf`
 * names it. Drawing a box selects it and shows its region task under it; the answer autosaves
 * like any other (its first server save waits for the box's create), survives a reload and the
 * autosave matrix (tab close, offline, Lock), and Submit refuses a box whose required region
 * task is unanswered, naming the task. The box is marked in the shape list and the viewer until
 * it is answered, and deleting it deletes its region answer.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";
import { interrupt, type Place, type Scenario, unlockInPlace, watchErrors } from "./autosave.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";
import {
  axialThroughCentre,
  openSeries,
  type Point3,
  uploadPhantom,
  volumeLoaded,
} from "./phantom.ts";
import { enableViewerHooks, LOCAL_SERVICES_ARGS, volumeHook } from "./viewer.ts";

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
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "extent",
      name: "Extent",
      type: "ygg.geometry.box@1",
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "lesion", name: "Lesion", color: "#FFB224" }] },
    },
    {
      id: "kind",
      name: "Kind",
      type: "ygg.classification.single@1",
      level: "region",
      regionOf: "extent",
      required: true,
      config: {
        options: [
          { id: "cyst", name: "Cyst" },
          { id: "solid", name: "Solid" },
        ],
      },
    },
  ],
});

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });
test.describe.configure({ mode: "default" });

let project: FreshProject;
let seriesId = "";

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  ({ project } = await FreshProject.createActive("region-tasks", MANIFEST, ["Modena"]));
  const page = await browser.newPage();
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await uploadPhantom(page, project, testInfo, "REGION-001");
  await page.goto("/");
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  seriesId = await openSeries(page, project);
  await page.close();
});

const place = (): Place => ({
  account: project.admin,
  path: `/projects/${project.id}/workspace?item=${seriesId}`,
  ready: async (page) => {
    await volumeLoaded(page);
    await expect(page.locator('[data-guide="task-extent"]')).toBeVisible({ timeout: 30_000 });
  },
});

const series = (page: Page) => page.locator('[data-guide="task-section-series"]');
const saved = (page: Page) =>
  expect(series(page).locator('[data-guide="save-state"]')).toHaveText("All changes saved.", {
    timeout: 30_000,
  });
const shapeItem = (page: Page, id: string) =>
  page.locator(`[data-guide="shape-item"][data-annotation="${id}"]`);
const kind = (scope: Page | Locator, name: string) =>
  scope
    .locator('[data-guide="region-tasks"] [data-guide="task-kind"]')
    .getByRole("radio", { name });

/** Picks an option of the selected box's region task. */
const pick = (page: Page, name: string) =>
  page
    .locator('[data-guide="region-tasks"] [data-guide="task-kind"]')
    .getByText(name, { exact: true })
    .click();

/** Draws box `n` on the axial slice z = 0, apart from the others; returns its annotation ID. */
async function drawBox(page: Page, n: number): Promise<string> {
  const x = -70 + 14 * n;
  const corners: [Point3, Point3] = [
    [x, -20, 0],
    [x + 8, -12, 0],
  ];
  await axialThroughCentre(page, seriesId);
  await page.locator('[data-guide="workspace-viewer"]').hover();
  await page.keyboard.press("o");
  for (const corner of corners) {
    const [cx, cy] = await volumeHook(page, seriesId).clientPoint("axial", corner);
    await page.mouse.click(cx, cy);
  }
  await page.keyboard.press("Escape");
  // A new shape is selected: its region tasks show under it.
  const selected = page.locator('[data-guide="shape-item"][data-selected]');
  await expect(selected).toHaveCount(1);
  const id = (await selected.getAttribute("data-annotation")) ?? "";
  await expect(kind(shapeItem(page, id), "Cyst")).toBeVisible();
  return id;
}

/** The reader's live region answers on the server, by the box they annotate. */
async function answers(): Promise<Record<string, string | undefined>> {
  const rows = await project.annotationsOf({ task: "kind" });
  return Object.fromEntries(
    rows
      .filter(({ row }) => row.deletedAt === null)
      .map(({ row, payload }) => [row.target.id, (payload.body as { choice?: string }).choice]),
  );
}

/** Box `id` is back with its answer, which reaches the server on that box. */
async function isBack(page: Page, id: string, choice: string): Promise<void> {
  await shapeItem(page, id).locator('[data-guide="shape-select"]').click();
  await expect(kind(shapeItem(page, id), choice)).toBeChecked();
  await saved(page);
  await expect.poll(async () => (await answers())[id], { timeout: 30_000 }).toBe("cyst");
  const box = await project.annotationsOf({ task: "extent" });
  expect(box.some(({ row }) => row.id === id && row.deletedAt === null)).toBe(true);
}

test("a region answer is saved on its box and back after a reload", async ({ context, page }) => {
  test.setTimeout(120_000);
  await context.addInitScript(enableViewerHooks);
  const errors = watchErrors(context);
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await page.goto(place().path);
  await unlockInPlace(page, place());
  const id = await drawBox(page, 0);
  await pick(page, "Cyst");
  await saved(page);
  await expect.poll(async () => (await answers())[id], { timeout: 30_000 }).toBe("cyst");

  await page.reload();
  await unlockInPlace(page, place());
  await isBack(page, id, "Cyst");
  // Selecting another shape switches the region tasks to it.
  const other = await drawBox(page, 1);
  await expect(kind(shapeItem(page, other), "Cyst")).not.toBeChecked();
  await expect(shapeItem(page, id).locator('[data-guide="region-tasks"]')).toHaveCount(0);
  // Answered, so that a later test of this worker meets no unanswered box.
  await pick(page, "Solid");
  await expect(kind(shapeItem(page, other), "Solid")).toBeChecked();
  await saved(page);
  expect(errors).toEqual([]);
});

const MATRIX: Scenario[] = ["a", "c", "d"];
for (const [n, scenario] of MATRIX.entries()) {
  test(`(${scenario}) a region answer drawn with its box survives the autosave matrix`, async ({
    context,
    page,
  }) => {
    test.setTimeout(150_000);
    await context.addInitScript(enableViewerHooks);
    const errors = watchErrors(context);
    let id = "";
    const back = await interrupt(scenario, context, page, place(), async (page) => {
      id = await drawBox(page, 2 + n);
      await pick(page, "Cyst");
    });
    await isBack(back, id, "Cyst");
    expect(errors).toEqual([]);
  });
}

test("Submit names a required region task left unanswered; deleting the box deletes its answer", async ({
  context,
  page,
}) => {
  test.setTimeout(120_000);
  await context.addInitScript(enableViewerHooks);
  const errors = watchErrors(context);
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await page.goto(place().path);
  await unlockInPlace(page, place());
  const id = await drawBox(page, 6);
  // Marked until answered, in the list and in the viewer.
  await expect(shapeItem(page, id)).toHaveAttribute("data-pending", "true");
  await expect(
    page.locator(`[data-guide="shape"][data-key$="${id}"][data-pending]`).first(),
  ).toBeAttached();

  await shapeItem(page, id).locator('[data-guide="shape-select"]').click();
  await series(page).locator('[data-guide="submit-tasks"]').click();
  await expect(series(page).locator('[data-guide="submit-error"]')).toHaveText(
    /^Answer Kind for Lesion \d+ first\.$/,
  );
  // The box is selected again, its region task shown and flagged.
  await expect(shapeItem(page, id)).toHaveAttribute("data-selected", "true");
  await expect(kind(shapeItem(page, id), "Cyst")).toBeVisible();

  await pick(page, "Cyst");
  await expect(shapeItem(page, id)).not.toHaveAttribute("data-pending");
  await expect(page.locator(`[data-guide="shape"][data-key$="${id}"][data-pending]`)).toHaveCount(
    0,
  );
  await saved(page);
  await expect.poll(async () => (await answers())[id], { timeout: 30_000 }).toBe("cyst");

  // The server deletes a box's region answers with it.
  await shapeItem(page, id).locator('[data-guide="shape-delete"]').click();
  await expect(shapeItem(page, id)).toHaveCount(0);
  await expect.poll(async () => (await answers())[id], { timeout: 30_000 }).toBeUndefined();
  expect(errors).toEqual([]);
});
