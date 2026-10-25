/**
 * Proposals and 3D shapes in annotate mode; the viewer ↔ panel link:
 *
 * - a processor's box proposal in voxel space (signed as the registered processor does) is drawn
 *   dashed while annotating, on every axial slice it spans and across the coronal view, and "Use
 *   this answer" takes it over as the reader's own box (`derivedFrom` naming it), which a reload
 *   keeps;
 * - on the CT (a DICOM volume), moving the axial slice changes the panel's image for asset-level
 *   tasks, and picking an image in the panel turns the axial view to its slice;
 * - on a series of three pictures (the stack viewer), scrolling changes the panel's image, and
 *   picking one in the panel shows it.
 */
import { expect, type Page, test } from "@playwright/test";
import { ORIENTATION_PNG, orientationPng } from "../../../scripts/seed/synthetic.ts";
import { type Place, unlockInPlace, watchErrors } from "./autosave.ts";
import { expectNoViolations } from "./axe.ts";
import { FreshProject } from "./fresh.ts";
import { annotating, signInWithOtp, unlockWithDeviceKey } from "./helpers.ts";
import { openSeries, type Point3, uploadPhantom, volumeLoaded } from "./phantom.ts";
import { enableViewerHooks, LOCAL_SERVICES_ARGS, viewerHook, volumeHook } from "./viewer.ts";

const BOX = "ygg.geometry.box@1";
const CLASSIFICATION = "ygg.classification.single@1";
const QUALITY = {
  options: [
    { id: "good", name: "Good" },
    { id: "poor", name: "Poor" },
  ],
};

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
    {
      id: "photo",
      plugin: "ygg.image2d@1",
      name: "Photo",
      formats: ["png"],
      deid: { profile: "strip-metadata" },
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [
    {
      id: "extent",
      name: "Extent",
      type: BOX,
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "lesion", name: "Lesion", color: "#FFB224" }] },
    },
    {
      id: "slice-quality",
      name: "Slice quality",
      type: CLASSIFICATION,
      level: "asset",
      modality: "ct",
      config: QUALITY,
    },
    {
      id: "photo-quality",
      name: "Photo quality",
      type: CLASSIFICATION,
      level: "asset",
      modality: "photo",
      config: QUALITY,
    },
  ],
  processors: [
    {
      id: "detector",
      trigger: "manual",
      access: "per-job",
      outputs: [{ output: "lesions", task: "extent" }],
    },
  ],
});

const DESCRIPTOR = {
  id: "ygg.detector",
  version: "1.0.0",
  name: "Detector",
  inputs: { level: "series", modalities: ["ygg.volume@1"] },
  outputs: [{ id: "lesions", type: BOX, labels: ["lesion"] }],
  triggers: ["manual"],
  access: "per-job",
};

/**
 * The proposal: voxels i, j 24…40 and slices k 14…18 of the phantom, whose voxel [i, j, k] lies at
 * LPS ((i − 31.5) · 4, (j − 31.5) · 4, (k − 16) · 5): x and y −30…34 mm, z −10…10 mm.
 */
const PROPOSED = {
  space: "voxel",
  frameOfReference: "series",
  geometry: { type: "Box", min: [24, 24, 14], max: [40, 40, 18] },
};
const [LOW, HIGH]: [Point3, Point3] = [
  [-30, -30, -10],
  [34, 34, 10],
];

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });
test.describe.configure({ mode: "serial" });

let project: FreshProject;
let seriesId = "";
let photoSeries = "";
let photos: string[] = [];
let proposal = "";

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  let sites: Map<string, string>;
  ({ project, sites } = await FreshProject.createActive("proposals-3d", MANIFEST, ["Modena"]));
  await project.registerProcessor("detector", DESCRIPTOR);
  const page = await browser.newPage();
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await uploadPhantom(page, project, testInfo, "BOX-001");
  await page.goto("/");
  await unlockWithDeviceKey(page, project.admin.device);
  seriesId = await openSeries(page, project);
  await page.close();
  proposal = await project.proposeAnswer(
    testInfo.outputPath("proposal.json"),
    "extent@1",
    BOX,
    { kind: "series", id: seriesId },
    { body: { label: "lesion" }, selector: PROPOSED },
  );
  // Three pictures in one series, uploaded in order.
  const { series } = await project.createSeries(
    sites.get("Modena") ?? "",
    "IMG-001",
    "photo",
    "ygg.image2d@1",
  );
  photoSeries = series;
  photos = [];
  const { width, height } = ORIENTATION_PNG;
  for (let n = 0; n < 3; n++) {
    photos.push(
      await project.uploadAsset(series, orientationPng(), {
        kind: "asset",
        format: "png",
        mediaType: "image/png",
        image: { width, height },
      }),
    );
  }
});

const ctPlace = (): Place => ({
  account: project.admin,
  path: annotating(`/projects/${project.id}/workspace?item=${seriesId}`),
  ready: async (page) => {
    await volumeLoaded(page);
    await expect(page.locator('[data-guide="task-extent"]')).toBeVisible({ timeout: 30_000 });
  },
});

async function enter(page: Page, place: Place): Promise<void> {
  await page.addInitScript(enableViewerHooks);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await page.goto(place.path);
  await unlockInPlace(page, place);
}

/** Moves the axial plane to slice `z` (a multiple of 5 mm) with the arrow keys over it. */
async function axialAt(page: Page, z: number): Promise<void> {
  const hook = volumeHook(page, seriesId);
  const at = async () => (await hook.focalPoint("axial"))[2];
  const [x, y] = await hook.clientPoint("axial", await hook.focalPoint("axial"));
  // The keys scroll the view last pointed at, one slice (5 mm) a press.
  await page.mouse.move(x + 3, y + 3);
  for (let n = 0; n < 40; n++) {
    const now = await at();
    if (Math.abs(now - z) < 0.5) return;
    const key = now < z === (upward ?? true) ? "ArrowUp" : "ArrowDown";
    await page.keyboard.press(key);
    await expect.poll(at).not.toBeCloseTo(now, 1);
    // Which way ArrowUp goes, learnt from the first press.
    if (upward === undefined) upward = (await at()) > now === (key === "ArrowUp");
  }
  expect(await at()).toBeCloseTo(z, 0);
}
/** Whether ArrowUp moves the axial plane towards +z (learnt once). */
let upward: boolean | undefined;

const inView = (page: Page, view: string, extra = "") =>
  page.locator(`[data-guide="shape-overlay"][data-view="${view}"] [data-guide="shape"]${extra}`);
const asset = (page: Page) => new URL(page.url()).searchParams.get("asset");

/** A shape's handles in the page (client pixels). */
async function handlesOf(page: Page, view: string, extra: string) {
  return page.evaluate(
    ([view, extra]) => {
      const svg = document.querySelector(`[data-guide="shape-overlay"][data-view="${view}"]`);
      const g = svg?.querySelector(`[data-guide="shape"]${extra}`);
      const box = svg?.getBoundingClientRect();
      return (g?.getAttribute("data-points") ?? "")
        .split(" ")
        .filter(Boolean)
        .map((pair) => {
          const [x = 0, y = 0] = pair.split(",").map(Number);
          return [x + (box?.left ?? 0), y + (box?.top ?? 0)] as [number, number];
        });
    },
    [view, extra] as const,
  );
}

/** Whether some handle lies within 1.5 px of `point`. */
const hasPoint = (points: readonly [number, number][], [x, y]: [number, number]) =>
  points.some(([px, py]) => Math.hypot(px - x, py - y) <= 1.5);

test("a processor's 3D box shows on each slice it spans while annotating, and is taken over", async ({
  context,
  page,
}) => {
  test.setTimeout(180_000);
  const errors = watchErrors(context);
  await enter(page, ctPlace());
  const proposed = '[data-proposal="true"]';

  // Dashed, read-only, on every axial slice from z = −10 to 10 mm, and on no other.
  for (const z of [0, 5, 10, -5, -10]) {
    await axialAt(page, z);
    await expect(inView(page, "axial", proposed)).toHaveCount(1);
  }
  for (const z of [15, -15]) {
    await axialAt(page, z);
    await expect(inView(page, "axial", proposed)).toHaveCount(0);
  }
  await axialAt(page, 0);
  const hook = volumeHook(page, seriesId);
  const axial = await handlesOf(page, "axial", proposed);
  for (const corner of [LOW, HIGH]) {
    expect(hasPoint(axial, await hook.clientPoint("axial", [corner[0], corner[1], 0]))).toBe(true);
  }
  // The coronal view shows its whole extent along z.
  const y = (await hook.focalPoint("coronal"))[1];
  const coronal = await handlesOf(page, "coronal", proposed);
  for (const corner of [LOW, HIGH]) {
    expect(hasPoint(coronal, await hook.clientPoint("coronal", [corner[0], y, corner[2]]))).toBe(
      true,
    );
  }

  // Listed in the task, with "Use this answer".
  const task = page.locator('[data-guide="task-extent"]');
  const item = task.locator('[data-guide="proposal"]');
  await expect(item).toContainText("Detector 1.0.0");
  await expect(item.locator('[data-guide="proposal-status"]')).toHaveText("Proposal");
  await expectNoViolations(page);
  // "Show in the view" brings its slice back.
  await axialAt(page, 15);
  await expect(inView(page, "axial", proposed)).toHaveCount(0);
  await item.locator('[data-guide="proposal-show"]').click();
  await expect.poll(async () => (await hook.focalPoint("axial"))[2]).toBeCloseTo(0, 0);
  await expect(inView(page, "axial", proposed)).toHaveCount(1);
  await item.locator('[data-guide="proposal-adopt"]').click();

  // The reader's own box replaces it in the viewer, selected, with the same voxels.
  await expect(inView(page, "axial", proposed)).toHaveCount(0);
  await expect(inView(page, "axial", '[data-selected="true"]')).toHaveCount(1);
  const selector = JSON.parse(
    (await inView(page, "axial").first().getAttribute("data-selector")) ?? "null",
  );
  expect(selector).toEqual(PROPOSED);
  await expect(item.locator('[data-guide="proposal-taken"]')).toBeVisible();
  await expect(item.locator('[data-guide="proposal-adopt"]')).toBeDisabled();
  await expect(
    page.locator('[data-guide="task-section-series"] [data-guide="save-state"]'),
  ).toHaveText("All changes saved.", { timeout: 30_000 });
  const mine = async () =>
    (await project.annotationsOf({ task: "extent" })).filter(
      ({ row }) => row.deletedAt === null && row.provenance.actor.kind === "user",
    );
  await expect.poll(async () => (await mine()).length, { timeout: 30_000 }).toBe(1);
  const [own] = await mine();
  expect(own?.row.provenance.derivedFrom).toEqual([proposal]);
  expect((own?.payload as { selector?: unknown } | undefined)?.selector).toEqual(PROPOSED);

  // A reload keeps it taken over: the reader's box on the slices it spans, the proposal not drawn.
  await page.reload();
  await unlockInPlace(page, ctPlace());
  await axialAt(page, 5);
  await expect(inView(page, "axial")).toHaveCount(1);
  await expect(inView(page, "axial", proposed)).toHaveCount(0);
  await expect(task.locator('[data-guide="proposal-taken"]')).toBeVisible();
  await expect(task.locator('[data-guide="shape-item"]')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("on a volume, the axial slice is the panel's image, and the panel's image turns the slice", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await enter(page, ctPlace());
  const picker = page.locator('[data-guide="task-image"]');
  await axialAt(page, 0);
  await expect.poll(() => asset(page), { timeout: 10_000 }).not.toBeNull();
  const centre = asset(page);
  await expect(page.locator('[data-guide="task-section-asset"]')).toBeVisible();

  // Another slice, another image.
  await axialAt(page, 20);
  await expect.poll(() => asset(page), { timeout: 10_000 }).not.toBe(centre);
  const twenty = asset(page);
  await axialAt(page, 0);
  await expect.poll(() => asset(page), { timeout: 10_000 }).toBe(centre);

  // Picking an image in the panel moves the axial view to its slice, which stays the panel's.
  const hook = volumeHook(page, seriesId);
  await picker.getByRole("button").click();
  await page.getByRole("option", { name: "Image 1 of 32" }).click();
  await expect.poll(async () => (await hook.focalPoint("axial"))[2]).not.toBeCloseTo(0, 0);
  const picked = asset(page);
  expect(picked).not.toBe(centre);
  const [, , z] = await hook.focalPoint("axial");
  expect(Math.abs(z / 5 - Math.round(z / 5))).toBeLessThan(0.01);
  await page.waitForTimeout(500);
  expect(asset(page)).toBe(picked);
  // Back through the viewer: the slices map to the same images both ways.
  await axialAt(page, 20);
  await expect.poll(() => asset(page), { timeout: 10_000 }).toBe(twenty);
  await axialAt(page, z);
  await expect.poll(() => asset(page), { timeout: 10_000 }).toBe(picked);
});

test("on a series of pictures, scrolling changes the panel's image, and the panel's image is shown", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const place: Place = {
    account: project.admin,
    path: annotating(`/projects/${project.id}/workspace?item=${photoSeries}`),
    ready: async (page) => {
      await expect(page.locator('[data-guide="stack-viewer"]')).toHaveAttribute(
        "data-state",
        "ready",
        { timeout: 30_000 },
      );
    },
  };
  await enter(page, place);
  const hook = viewerHook(page, photoSeries);
  // The viewer opens on the middle picture, and the panel takes it.
  await expect.poll(() => hook.index()).toBe(1);
  await expect.poll(() => asset(page), { timeout: 10_000 }).toBe(photos[1]);
  const picker = page.locator('[data-guide="task-image"]');
  await expect(picker).toContainText("Image 2 of 3");

  // Scrolling the viewer: the next picture, in the panel too.
  const canvas = page.locator('[data-guide="stack-viewer"]');
  await canvas.hover();
  await page.mouse.wheel(0, 120);
  await expect.poll(() => hook.index()).not.toBe(1);
  const index = await hook.index();
  await expect.poll(() => asset(page), { timeout: 10_000 }).toBe(photos[index]);
  await expect(picker).toContainText(`Image ${index + 1} of 3`);

  // Picking the first picture in the panel shows it.
  await picker.getByRole("button").click();
  await page.getByRole("option", { name: "Image 1 of 3" }).click();
  await expect.poll(() => hook.index()).toBe(0);
  await page.waitForTimeout(500);
  expect(asset(page)).toBe(photos[0]);
  await expectNoViolations(page);
});
