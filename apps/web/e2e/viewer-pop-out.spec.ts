/**
 * The viewer pop-out spike (docs/spikes/viewer-pop-out.md): can the viewer, with its Cornerstone
 * viewports, move into a Document Picture-in-Picture window as the task panel and the tools do
 * (`packages/viewer-shell/src/popout.tsx`)?
 *
 * The app has no such button: the test moves the viewer's DOM node into a window it opens itself
 * (a pressed button, for the user activation the API needs), the way the shell moves a zone, and
 * records what still works there. Each finding the spike document cites is one assertion here,
 * so a Cornerstone or Chromium upgrade that changes one fails this test.
 */
import { gzipSync } from "node:zlib";
import { expect, type Page, test } from "@playwright/test";
import {
  ORIENTATION_PNG,
  orientationPhantom,
  orientationPng,
} from "../../../scripts/seed/synthetic.ts";
import { FreshProject } from "./fresh.ts";
import { signInWithOtp, unlockHere, unlockWithDeviceKey } from "./helpers.ts";
import { enableViewerHooks, LOCAL_SERVICES_ARGS, viewerHook } from "./viewer.ts";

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
  const created = await FreshProject.createActive("viewer-pop-out", MANIFEST, ["Modena"]);
  project = created.project;
  const site = created.sites.get("Modena") ?? "";
  ({ series: photo } = await project.createSeries(site, "VPO-001", "photo", "ygg.image2d@1"));
  const { width, height } = ORIENTATION_PNG;
  await project.uploadAsset(photo, orientationPng(), {
    kind: "asset",
    format: "png",
    mediaType: "image/png",
    image: { width, height },
  });
  ({ series: volume } = await project.createSeries(site, "VPO-002", "mr", "ygg.volume@1"));
  await project.uploadAsset(volume, gzipSync(orientationPhantom("sform-las")), {
    kind: "asset",
    format: "nifti",
    mediaType: "application/gzip",
  });
});

async function open(page: Page, series: string, guide: string): Promise<void> {
  await page.goto(`/projects/${project.id}/workspace?item=${series}`);
  await unlockHere(page);
  await expect(page.locator(`[data-guide="${guide}"]`).first()).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 30_000 },
  );
}

/**
 * Adds a button that opens a Document Picture-in-Picture window, copies the page's stylesheets
 * into it and moves the viewer's node (the box the viewers fill) there; pressed again (in the
 * window), it puts the node back where it was. Returns the window's page.
 */
async function popOutViewer(page: Page): Promise<Page> {
  await page.evaluate(() => {
    const viewer = document.querySelector('[data-guide="workspace-viewer"]');
    const node = viewer?.lastElementChild;
    if (!(node instanceof HTMLElement)) throw new Error("no viewer node");
    const home = { parent: node.parentElement as HTMLElement, next: node.nextSibling };
    const button = document.createElement("button");
    button.textContent = "Spike: pop out the viewer";
    button.dataset.spike = "pop-out";
    button.style.cssText = "position:fixed;inset-block-start:0;inset-inline-start:0;z-index:99";
    document.body.append(button);
    type Pip = { requestWindow(o: object): Promise<Window> };
    button.addEventListener("click", async () => {
      const pip = (window as unknown as { documentPictureInPicture: Pip }).documentPictureInPicture;
      const opened = await pip.requestWindow({ width: 640, height: 480 });
      for (const style of document.querySelectorAll('style, link[rel="stylesheet"]')) {
        opened.document.head.append(opened.document.importNode(style, true));
      }
      opened.document.documentElement.className = document.documentElement.className;
      opened.document.body.style.cssText = "margin:0;block-size:100dvh;display:flex";
      node.style.flex = "1";
      opened.document.body.append(node);
      const back = opened.document.createElement("button");
      back.textContent = "Spike: put the viewer back";
      back.dataset.spike = "pop-in";
      back.style.cssText = "position:fixed;inset-block-start:0;inset-inline-end:0;z-index:99";
      back.addEventListener("click", () => opened.close());
      opened.document.body.append(back);
      opened.addEventListener("pagehide", () => {
        node.style.flex = "";
        home.parent.insertBefore(node, home.next);
      });
    });
  });
  const opened = page.context().waitForEvent("page");
  await page.locator('[data-spike="pop-out"]').click();
  const pip = await opened;
  await expect(
    pip.locator('[data-guide="workspace-viewer"], [data-state="ready"]').first(),
  ).toBeAttached();
  return pip;
}

/** The largest difference of a colour channel between `actual` and `expected`. */
const farthest = (
  actual: readonly (readonly number[])[],
  expected: readonly (readonly number[])[],
): number =>
  Math.max(
    ...expected.flatMap((colour, i) =>
      colour.map((value, channel) => Math.abs((actual[i]?.[channel] ?? -255) - value)),
    ),
  );

/** The size of the first Cornerstone canvas in `target`: drawn (pixels) and displayed (CSS). */
const canvasSize = (target: Page) =>
  target
    .locator("canvas.cornerstone-canvas")
    .first()
    .evaluate((canvas: HTMLCanvasElement) => ({
      width: canvas.width,
      height: canvas.height,
      clientWidth: canvas.clientWidth,
      clientHeight: canvas.clientHeight,
    }));

/** Whether a canvas's drawn size is its displayed one (device pixel ratio 1 in the suite). */
const followsItsBox = async (target: Page) => {
  const size = await canvasSize(target);
  return size.width === size.clientWidth && size.height === size.clientHeight;
};

test("the picture's viewport renders in a Picture-in-Picture window and follows its size", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.addInitScript(enableViewerHooks);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await open(page, photo, "stack-viewer");
  const hook = viewerHook(page, photo);
  const onPage = await canvasSize(page);
  const { width, height } = ORIENTATION_PNG;
  // The red marker, the blue one, the background.
  const pixels: [number, number][] = [
    [2, 2],
    [width - 3, 2],
    [width / 2, height - 3],
  ];
  const seen = async () => {
    const samples = [];
    for (const pixel of pixels) samples.push((await hook.sampleImage(pixel)).rgb);
    return samples;
  };
  const onPageColours = await seen();
  const expected = [ORIENTATION_PNG.red, ORIENTATION_PNG.blue, ORIENTATION_PNG.background];
  expect(farthest(onPageColours, expected)).toBeLessThan(8);

  const pip = await popOutViewer(page);
  await expect(page.locator("canvas.cornerstone-canvas")).toHaveCount(0);
  // The page's ResizeObserver sees the node in the other document, and the engine resizes the
  // viewport to the window: the canvas is not stretched.
  await expect.poll(() => followsItsBox(pip), { timeout: 5_000 }).toBe(true);
  const inWindow = await canvasSize(pip);
  expect(inWindow.clientWidth).toBe(await pip.evaluate(() => window.innerWidth));
  // The page's one rendering engine still draws into the canvas, now in the window: the
  // picture's pixels are there, as on the page (the hook reads the canvas the window shows).
  expect((await hook.sampleImage(pixels[0] ?? [0, 0])).size).toEqual([
    inWindow.clientWidth,
    inWindow.clientHeight,
  ]);
  expect(farthest(await seen(), expected)).toBeLessThan(8);

  // The window closes: the node comes back, and the canvas follows the page's box again.
  const closed = pip.waitForEvent("close");
  await pip.locator('[data-spike="pop-in"]').click();
  await closed;
  await expect(page.locator("canvas.cornerstone-canvas")).toHaveCount(1);
  await expect.poll(() => followsItsBox(page), { timeout: 5_000 }).toBe(true);
  expect((await canvasSize(page)).width).toBe(onPage.width);
});

test("in the window, the wheel moves through slices but Cornerstone's drags stop", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signInWithOtp(page, project.admin.email);
  await unlockWithDeviceKey(page, project.admin.device);
  await open(page, volume, "volume-viewer");
  // The left button adjusts the window (MPR starts on the crosshairs).
  await page.locator('[data-guide="volume-tool-window-level"]').click();
  const pip = await popOutViewer(page);
  await expect.poll(() => followsItsBox(pip), { timeout: 5_000 }).toBe(true);
  const position = pip.locator('[data-guide="volume-position"]').first();
  const voi = pip.locator('[data-guide="volume-voi"]').first();
  const canvas = pip.locator("canvas.cornerstone-canvas").first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("no canvas in the window");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];

  // The wheel listens on the viewport's element: it works in the window.
  const before = await position.textContent();
  await pip.mouse.move(x, y);
  for (let i = 0; i < 3; i++) await pip.mouse.wheel(0, 100);
  await expect(position).not.toHaveText(before ?? "");

  // A left drag (the window/level tool) starts on the element, but Cornerstone follows the drag
  // with `mousemove` and `mouseup` listeners on the page's `document`: the window's events never
  // reach them, so the window does not change.
  const level = await voi.textContent();
  await pip.mouse.move(x, y);
  await pip.mouse.down();
  await pip.mouse.move(x + 80, y + 60, { steps: 8 });
  await pip.mouse.up();
  await pip.waitForTimeout(500);
  await expect(voi).toHaveText(level ?? "");

  // Forwarding the window's `mousemove` and `mouseup` to the page's `document` is enough: the
  // same drag now changes the window.
  await page.evaluate(() => {
    type Pip = { window: Window | null };
    const pip = (window as unknown as { documentPictureInPicture: Pip }).documentPictureInPicture;
    for (const type of ["mousemove", "mouseup"]) {
      pip.window?.document.addEventListener(type, (event) => {
        document.dispatchEvent(new MouseEvent(type, event as MouseEvent));
      });
    }
  });
  await pip.mouse.move(x, y);
  await pip.mouse.down();
  await pip.mouse.move(x + 80, y + 60, { steps: 8 });
  await pip.mouse.up();
  await expect(voi).not.toHaveText(level ?? "");

  // Back on the page, the drag works as before.
  const closed = pip.waitForEvent("close");
  await pip.locator('[data-spike="pop-in"]').click();
  await closed;
  const home = await page.locator("canvas.cornerstone-canvas").first().boundingBox();
  if (!home) throw new Error("no canvas on the page");
  const [hx, hy] = [home.x + home.width / 2, home.y + home.height / 2];
  const onPage = page.locator('[data-guide="volume-voi"]').first();
  const unchanged = await onPage.textContent();
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + 80, hy + 60, { steps: 8 });
  await page.mouse.up();
  await expect(onPage).not.toHaveText(unchanged ?? "");
});
