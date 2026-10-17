/**
 * The workspace's side panels (spec §12): dragged wider or narrower from their inner edge, the
 * viewer gives or takes the width; closed, they leave their space empty and the viewer keeps its
 * size. Whatever changes the viewer's size (a panel, focus mode, the window), every viewport's
 * canvas follows it, so an image is never stretched: its pixels are as wide as they are tall.
 */
import { gzipSync } from "node:zlib";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  ORIENTATION_PNG,
  orientationPhantom,
  orientationPng,
} from "../../../scripts/seed/synthetic.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockHere, unlockWithDeviceKey } from "./helpers.ts";
import { LOCAL_SERVICES_ARGS } from "./viewer.ts";

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  modalities: [
    {
      id: "photo",
      plugin: "ygg.image2d@1",
      name: "Photo",
      formats: ["png"],
      deid: { profile: "strip-metadata" },
    },
    {
      id: "mr",
      plugin: "ygg.volume@1",
      name: "MR",
      formats: ["nifti"],
      deid: { profile: "ps3.15-basic" },
      layout: "mpr",
    },
  ],
  structure: { timepoints: [{ id: "baseline", name: "Baseline" }] },
  tasks: [],
});

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS }, viewport: { width: 1440, height: 900 } });

let project: FreshProject;
let photo = "";
let volume = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const created = await FreshProject.createActive("panels", MANIFEST, ["Modena"]);
  project = created.project;
  const site = created.sites.get("Modena") ?? "";
  ({ series: photo } = await project.createSeries(site, "PAN-001", "photo", "ygg.image2d@1"));
  const { width, height } = ORIENTATION_PNG;
  await project.uploadAsset(photo, orientationPng(), {
    kind: "asset",
    format: "png",
    mediaType: "image/png",
    image: { width, height },
  });
  ({ series: volume } = await project.createSeries(site, "PAN-002", "mr", "ygg.volume@1"));
  await project.uploadAsset(volume, gzipSync(orientationPhantom("sform-las")), {
    kind: "asset",
    format: "nifti",
    mediaType: "application/gzip",
  });
});

/**
 * How far from square a displayed canvas pixel is, at worst, over the viewer's canvases: the
 * horizontal scale of the drawing (its pixels per CSS pixel) over the vertical one, minus one.
 */
const stretch = (page: Page) =>
  page.locator('[data-guide="workspace-viewer"]').evaluate((viewer) => {
    let worst = 0;
    for (const canvas of viewer.querySelectorAll("canvas")) {
      if (canvas.clientWidth < 8 || canvas.clientHeight < 8) continue;
      const x = canvas.width / canvas.clientWidth;
      const y = canvas.height / canvas.clientHeight;
      worst = Math.max(worst, Math.abs(x / y - 1));
    }
    return worst;
  });

/** Waits until no canvas is stretched (the viewports follow their elements within a frame). */
const notStretched = (page: Page) =>
  expect.poll(() => stretch(page), { timeout: 5_000 }).toBeLessThan(0.02);

const widthOf = async (locator: Locator) => (await locator.boundingBox())?.width ?? 0;

async function open(page: Page, series: string, guide: string): Promise<void> {
  await page.goto(`/projects/${project.id}/workspace?item=${series}`);
  await unlockHere(page);
  await expect(page.locator(`[data-guide="${guide}"]`).first()).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 30_000 },
  );
}

/** Drags `separator` by `dx` CSS pixels. */
async function drag(page: Page, separator: Locator, dx: number): Promise<void> {
  const box = await separator.boundingBox();
  if (!box) throw new Error("the separator is not shown");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 6 });
  await page.mouse.up();
}

test("panels resize, close without moving the viewer, and never stretch the image", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  const viewer = page.locator('[data-guide="workspace-viewer"]');
  const worklistEdge = page.getByRole("separator", { name: "Worklist width" });
  const tasksEdge = page.getByRole("separator", { name: "Task panel width" });

  await test.step("a picture: closing a panel keeps the viewer's size", async () => {
    await open(page, photo, "stack-viewer");
    await notStretched(page);
    const before = await widthOf(viewer);
    await page.getByRole("button", { name: "Hide the task panel" }).click();
    await expect(page.locator('[data-guide="workspace-task-panel"]')).toBeHidden();
    expect(await widthOf(viewer)).toBe(before);
    await page.getByRole("button", { name: "Show the task panel" }).click();
    await page.getByRole("button", { name: "Hide the worklist" }).click();
    expect(await widthOf(viewer)).toBe(before);
    await page.getByRole("button", { name: "Show the worklist" }).click();
    await notStretched(page);
  });

  await test.step("dragging an edge gives the viewer's width to the panel, and back", async () => {
    const before = await widthOf(viewer);
    await drag(page, worklistEdge, 120);
    await expect(worklistEdge).toHaveAttribute("aria-valuenow", "408");
    expect(await widthOf(viewer)).toBeCloseTo(before - 120, 0);
    await notStretched(page);
    await drag(page, tasksEdge, 100);
    await expect(tasksEdge).toHaveAttribute("aria-valuenow", "256");
    await notStretched(page);
    // The widths are this browser's: a reload keeps them.
    await page.reload();
    await unlockHere(page);
    await expect(worklistEdge).toHaveAttribute("aria-valuenow", "408");
    await expect(tasksEdge).toHaveAttribute("aria-valuenow", "256");
  });

  await test.step("focus mode and a resized window keep the pixels square", async () => {
    await expect(page.locator('[data-guide="stack-viewer"]')).toHaveAttribute(
      "data-state",
      "ready",
      { timeout: 30_000 },
    );
    await page.keyboard.press("f");
    await notStretched(page);
    await page.keyboard.press("f");
    await page.setViewportSize({ width: 1100, height: 760 });
    await notStretched(page);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await test.step("a volume: every view of the MPR follows the panels", async () => {
    await open(page, volume, "volume-viewer");
    await notStretched(page);
    await drag(page, worklistEdge, -150);
    await notStretched(page);
    await page.getByRole("button", { name: "Hide the task panel" }).click();
    await page.keyboard.press("f");
    await notStretched(page);
    await page.keyboard.press("f");
    await notStretched(page);
  });
});
