/**
 * Hidden repeat items of a geometry task (spec §6, manifest `repeat`): a required box task with
 * a required region task repeats its one series. The reader draws a box and answers its region
 * task; "Next item", nothing else being left, brings the series back for a second reading: the
 * first box is neither listed nor drawn, the reader draws another box and answers again, and the
 * server keeps both readings, the second box and its region answer as second readings.
 */
import { expect, type Page, test } from "@playwright/test";
import { type Place, unlockInPlace, watchErrors } from "./autosave.ts";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import {
  annotating,
  expandShapeLists,
  expectSynced,
  signInWithOtp,
  unlockWithDeviceKey,
} from "./helpers.ts";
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
      required: true,
      repeat: { percent: 100, after: 1 },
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
// These tests read the task panel's shape rows: the list expanded.
test.beforeEach(({ context }) => expandShapeLists(context));

let project: FreshProject;
let seriesId = "";

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  ({ project } = await FreshProject.createActive("repeat-shapes", MANIFEST, ["Modena"]));
  const page = await browser.newPage();
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await uploadPhantom(page, project, testInfo, "REPEAT-001");
  await page.goto("/");
  await unlockWithDeviceKey(page, project.admin.device);
  seriesId = await openSeries(page, project);
  await page.close();
});

const place = (): Place => ({
  account: project.admin,
  path: annotating(`/projects/${project.id}/workspace?item=${seriesId}`),
  ready: async (page) => {
    await volumeLoaded(page);
    await expect(page.locator('[data-guide="task-extent"]')).toBeVisible({ timeout: 30_000 });
  },
});
const shapeItems = (page: Page) => page.locator('[data-guide="shape-item"]');

/** Draws box `n` on the axial slice z = 0 and answers its region task; returns its ID. */
async function drawBox(page: Page, n: number, answer: string): Promise<string> {
  const x = -70 + 14 * n;
  const corners: [Point3, Point3] = [
    [x, -20, 0],
    [x + 8, -12, 0],
  ];
  const [, , z] = await volumeHook(page, seriesId).focalPoint("axial");
  if (Math.abs(z) >= 0.05) await axialThroughCentre(page, seriesId);
  await page.locator('[data-guide="workspace-viewer"]').hover();
  await page.keyboard.press("o");
  for (const corner of corners) {
    const [cx, cy] = await volumeHook(page, seriesId).clientPoint("axial", corner);
    await page.mouse.click(cx, cy);
  }
  await page.keyboard.press("Escape");
  const selected = page.locator('[data-guide="shape-item"][data-selected]');
  await expect(selected).toHaveCount(1);
  const id = (await selected.getAttribute("data-annotation")) ?? "";
  await page
    .locator('[data-guide="region-tasks"] [data-guide="task-kind"]')
    .getByText(answer, { exact: true })
    .click();
  return id;
}

test("a box task's item comes back for a second reading without the first box", async ({
  context,
  page,
}) => {
  test.setTimeout(240_000);
  await context.addInitScript(enableViewerHooks);
  const errors = watchErrors(context);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(place().path);
  await unlockInPlace(page, place());
  const first = await drawBox(page, 0, "Cyst");
  await expectSynced(page);
  // Leaving the item submits it; the queue may answer before that lands (one item only).
  const next = page.locator('[data-guide="next-item"]');
  await next.click();
  await expect
    .poll(
      async () =>
        (await project.annotationsOf({ task: "extent" })).find(({ row }) => row.id === first)?.row
          .status,
      { timeout: 30_000 },
    )
    .toBe("submitted");
  if (!page.url().includes("repeat=")) await next.click();

  // The same series again, as a second reading: no box of the first reading.
  await expect(page).toHaveURL(/repeat=/, { timeout: 30_000 });
  await volumeLoaded(page);
  await expect(page.locator('[data-guide="task-extent"]')).toBeVisible({ timeout: 30_000 });
  await expect(shapeItems(page)).toHaveCount(0);
  await expect(page.locator('[data-guide="shape"]')).toHaveCount(0);
  await expectNoViolations(page);
  const second = await drawBox(page, 1, "Solid");
  await expect(shapeItems(page)).toHaveCount(1);
  await expectSynced(page);

  const boxes = (await project.annotationsOf({ task: "extent" })).filter(
    ({ row }) => row.deletedAt === null,
  );
  expect(boxes.map(({ row }) => [row.id, row.reading ?? 1]).sort()).toEqual(
    [
      [first, 1],
      [second, 2],
    ].sort(),
  );
  await expect
    .poll(
      async () =>
        (await project.annotationsOf({ task: "kind" }))
          .filter(({ row }) => row.deletedAt === null)
          .map(({ row, payload }) => [
            row.target.id,
            row.reading ?? 1,
            (payload.body as { choice?: string }).choice,
          ])
          .sort(),
      { timeout: 30_000 },
    )
    .toEqual(
      [
        [first, 1, "cyst"],
        [second, 2, "solid"],
      ].sort(),
    );
  expect(errors).toEqual([]);
});
