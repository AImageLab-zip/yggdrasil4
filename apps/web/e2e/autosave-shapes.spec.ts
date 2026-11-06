/**
 * Shapes in progress and typed numbers survive the autosave matrix (CLAUDE.md's autosave
 * invariant; scenarios in `autosave.ts`). Each scenario, on the orientation phantom's axial slice,
 * clicks three vertices of a polygon without closing it, arms the box tool (a tool change keeps
 * the polygon) and clicks a box's first corner, then types a number without leaving its field,
 * and is cut short. Back in the workspace, the number is in its field, and the polygon and the
 * box's first corner are on screen: closing the polygon and setting the box's second corner saves
 * both, and the server holds all three.
 */
import { expect, type Page, test } from "@playwright/test";
import { interrupt, type Place, SCENARIOS, type Scenario, watchErrors } from "./autosave.ts";
import { FreshProject } from "./fresh.ts";
import {
  annotating,
  expectSynced,
  showTask,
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
import { drawnSketches, enableViewerHooks, LOCAL_SERVICES_ARGS, volumeHook } from "./viewer.ts";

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
      id: "outline",
      name: "Outline",
      type: "ygg.geometry.polygon@1",
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "lesion", name: "Lesion", color: "#0091FF" }] },
    },
    {
      id: "extent",
      name: "Extent",
      type: "ygg.geometry.box@1",
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "lesion", name: "Lesion", color: "#FFB224" }] },
    },
    {
      id: "size",
      name: "Size",
      type: "ygg.value.number@1",
      level: "series",
      modality: "ct",
      config: { unit: "mm", minimum: 0, maximum: 500 },
    },
  ],
});

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });
// Each test stands alone (its own patient, place or values), so one failing does not skip the rest.
test.describe.configure({ mode: "default" });

let project: FreshProject;
let seriesId = "";

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  ({ project } = await FreshProject.createActive("autosave-shapes", MANIFEST, ["Modena"]));
  const page = await browser.newPage();
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await uploadPhantom(page, project, testInfo, "SHAPES-001");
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
    await expect(page.locator('[data-guide="task-switcher"]')).toBeVisible({ timeout: 30_000 });
  },
});

const sizeField = (page: Page) =>
  page.locator('[data-guide="task-size"]').getByRole("textbox", { name: "Size" });

/** Where each scenario draws on the axial slice z = 0 (LPS millimetres), apart from the others. */
function points(n: number) {
  const x = -60 + 16 * n;
  const vertices: Point3[] = [
    [x, -40, 0],
    [x + 10, -40, 0],
    [x + 5, -30, 0],
  ];
  const corners: [Point3, Point3] = [
    [x, 20, 0],
    [x + 10, 30, 0],
  ];
  return { vertices, corners, size: `${10 + n}.5` };
}

async function click(page: Page, world: Point3): Promise<void> {
  const [x, y] = await volumeHook(page, seriesId).clientPoint("axial", world);
  await page.mouse.click(x, y);
}

/** Three vertices of a polygon, the box's first corner, then digits typed into Size. */
async function draw(page: Page, n: number): Promise<void> {
  const { vertices, corners, size } = points(n);
  await axialThroughCentre(page, seriesId);
  // Each task's tools come with it.
  await showTask(page, "Outline");
  await page.locator('[data-guide="workspace-viewer"]').hover();
  await page.keyboard.press("g");
  for (const vertex of vertices) await click(page, vertex);
  await showTask(page, "Extent");
  await page.locator('[data-guide="workspace-viewer"]').hover();
  await page.keyboard.press("o");
  await click(page, corners[0]);
  // One task at a time: the number is on the questions' page.
  await showTask(page, "Questions");
  // Typed over the last scenario's value, and left without leaving the field.
  await sizeField(page).selectText();
  await sizeField(page).pressSequentially(size);
}

const near = (a: readonly number[], b: readonly number[], tolerance = 1.5) =>
  a.length === b.length && a.every((value, i) => Math.abs(value - (b[i] ?? 0)) <= tolerance);

/** The work is back on screen; finishing the shapes saves them, with the number. */
async function isBack(page: Page, n: number): Promise<void> {
  const { vertices, corners, size } = points(n);
  await showTask(page, "Questions");
  await expect(sizeField(page)).toHaveValue(size);
  await axialThroughCentre(page, seriesId);
  await expect
    .poll(async () => {
      const sketches = await drawnSketches(page, "axial");
      return sketches.map(({ task, points }) => `${task}:${points.length}`).sort();
    })
    .toEqual(["extent:1", "outline:3"]);
  await showTask(page, "Outline");
  await page.locator('[data-guide="workspace-viewer"]').hover();
  await page.keyboard.press("g");
  await click(page, vertices[0] ?? [0, 0, 0]);
  await showTask(page, "Extent");
  await page.locator('[data-guide="workspace-viewer"]').hover();
  await page.keyboard.press("o");
  await click(page, corners[1]);
  await expect.poll(async () => (await drawnSketches(page, "axial")).length).toBe(0);
  await expectSynced(page);
  await expect
    .poll(
      async () => {
        const rows = await project.annotations(seriesId);
        const of = (task: string) =>
          rows.filter(({ row }) => row.task === `${task}@1`).map(({ payload }) => payload);
        type Geometry = { coordinates?: number[][][]; min?: number[]; max?: number[] };
        const geometry = (payload: unknown) =>
          (payload as { selector?: { geometry?: Geometry } }).selector?.geometry ?? {};
        const polygon = of("outline").some((payload) => {
          const ring = geometry(payload).coordinates?.[0] ?? [];
          return vertices.every((vertex) => ring.some((point) => near(point, vertex)));
        });
        const box = of("extent").some((payload) => {
          const { min = [], max = [] } = geometry(payload);
          return near(min, [corners[0][0], corners[0][1], 0]) && near(max, corners[1]);
        });
        const value = of("size").map(({ body }) => (body as { value?: number }).value);
        return { polygon, box, value };
      },
      { timeout: 30_000 },
    )
    .toEqual({ polygon: true, box: true, value: [Number(size)] });
}

for (const [n, [scenario, name]] of Object.entries(SCENARIOS).entries()) {
  test(`(${scenario}) ${name} keeps an unfinished polygon, a box's first corner and a typed number`, async ({
    context,
    page,
  }) => {
    test.setTimeout(150_000);
    await context.addInitScript(enableViewerHooks);
    const errors = watchErrors(context);
    const back = await interrupt(scenario as Scenario, context, page, place(), (page) =>
      draw(page, n),
    );
    await isBack(back, n);
    expect(errors).toEqual([]);
  });
}
