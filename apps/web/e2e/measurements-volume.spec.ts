/**
 * Measurements on a CT volume: in patient millimetres, with Hounsfield units.
 *
 * - a probe reads the CT value under it, in HU;
 * - an ellipse on the axial slice gives its area in mm² and the HU statistics inside it;
 * - a bidirectional measurement gives both axes in mm;
 * - a box drawn on the axial slice is stretched across slices from the coronal view (a 3D box)
 *   and measures its volume in mm³; a reload keeps every value.
 */
import { expect, type Page, test } from "@playwright/test";
import { FreshProject } from "./fresh.ts";
import {
  expectSynced,
  showTask,
  signInWithOtp,
  unlockHere,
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

const task = (id: string, name: string, type: string, color: string) => ({
  id,
  name,
  type,
  level: "series",
  modality: "ct",
  config: { labels: [{ id: "mark", name: `${name} mark`, color }] },
});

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
    task("probe", "Probe", "ygg.geometry.probe@1", "#F76B15"),
    task("ellipse", "Ellipse", "ygg.geometry.ellipse@1", "#12A594"),
    task("bidirectional", "Bidirectional", "ygg.geometry.bidirectional@1", "#8E4EC6"),
    task("extent", "Extent", "ygg.geometry.box@1", "#FFB224"),
  ],
});

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });

let project: FreshProject;

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  ({ project } = await FreshProject.createActive("measurements-ct", MANIFEST, ["Modena"]));
  const page = await browser.newPage();
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await uploadPhantom(page, project, testInfo, "MEAS-CT-001");
  await page.close();
});

type Quantity = { value: number; unit: string };

/** Within 3 % of `expected`: the clicks land on screen pixels. */
const expectNear = (value: number | undefined, expected: number) =>
  expect(Math.abs((value ?? 0) / expected - 1)).toBeLessThan(0.03);

async function measurementsOf(page: Page, view: string, task: string) {
  const shape = page.locator(
    `[data-guide="shape-overlay"][data-view="${view}"] [data-guide="shape"][data-task="${task}"]`,
  );
  await expect(shape).toHaveCount(1);
  return JSON.parse((await shape.getAttribute("data-measurements")) ?? "{}") as Record<
    string,
    Quantity
  > & { scale?: string; samples?: number };
}

test("probe, ellipse, bidirectional and a 3D box measure in millimetres and HU", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.addInitScript(enableViewerHooks);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  const seriesId = await openSeries(page, project, true);
  await axialThroughCentre(page, seriesId);
  const hook = volumeHook(page, seriesId);
  const click = async (plane: string, world: Point3) => {
    const [x, y] = await hook.clientPoint(plane, world);
    await page.mouse.click(x, y);
  };
  const drag = async (plane: string, from: Point3, to: Point3) => {
    const [x0, y0] = await hook.clientPoint(plane, from);
    const [x1, y1] = await hook.clientPoint(plane, to);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x1, y1, { steps: 8 });
    await page.mouse.up();
  };
  const viewer = page.locator('[data-guide="workspace-viewer"]');
  const y = (await hook.focalPoint("coronal"))[1];

  await showTask(page, "Probe");
  await viewer.hover();
  await page.keyboard.press("u");
  await click("axial", [0, y, 0]);
  const probe = await measurementsOf(page, "axial", "probe");
  expect(probe.value?.unit).toBe("HU");
  expect(Number.isFinite(probe.value?.value)).toBe(true);

  await showTask(page, "Ellipse");
  await viewer.hover();
  await page.keyboard.press("y");
  await drag("axial", [-40, y - 20, 0], [-20, y - 10, 0]);
  const ellipse = await measurementsOf(page, "axial", "ellipse");
  expect(ellipse.scale).toBe("spacing");
  expect(ellipse.area?.unit).toBe("mm2");
  expectNear(ellipse.area?.value, Math.PI * 10 * 5);
  expect(ellipse.mean?.unit).toBe("HU");
  expect(ellipse.samples).toBeGreaterThan(0);

  await showTask(page, "Bidirectional");
  await viewer.hover();
  await page.keyboard.press("j");
  await drag("axial", [10, y + 20, 0], [40, y + 20, 0]);
  const bidirectional = await measurementsOf(page, "axial", "bidirectional");
  expect(bidirectional.longAxis?.unit).toBe("mm");
  expectNear(bidirectional.longAxis?.value, 30);
  expectNear(bidirectional.shortAxis?.value, 15);

  // A box on the axial slice, across the coronal plane, then stretched to z = 20 from there.
  await showTask(page, "Extent");
  await viewer.hover();
  await page.keyboard.press("o");
  await drag("axial", [-30, y - 10, 0], [-10, y + 10, 0]);
  const flat = await measurementsOf(page, "axial", "extent");
  expectNear(flat.area?.value, 400);
  await page.keyboard.press("Escape");
  const coronal = page.locator(
    '[data-guide="shape-overlay"][data-view="coronal"] [data-guide="shape"][data-task="extent"]',
  );
  await expect(coronal).toHaveCount(1);
  await coronal.locator('[data-guide="shape-handle"]').nth(2).click();
  await click("coronal", [-10, y, 20]);
  await expect
    .poll(async () => (await measurementsOf(page, "coronal", "extent")).volume?.unit)
    .toBe("mm3");
  const box = await measurementsOf(page, "coronal", "extent");
  // Within the screen pixels the clicks land on (about 1 %).
  expect(Math.abs((box.volume?.value ?? 0) / 8000 - 1)).toBeLessThan(0.04);

  await expectSynced(page);
  await page.reload();
  await unlockHere(page);
  await volumeLoaded(page);
  await axialThroughCentre(page, seriesId);
  expect((await measurementsOf(page, "coronal", "extent")).volume).toEqual(box.volume);
  expect((await measurementsOf(page, "axial", "ellipse")).area?.unit).toBe("mm2");
});
