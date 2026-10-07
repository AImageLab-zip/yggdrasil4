/**
 * Labelmap strokes survive the tab going away and the keys locking (WP-51, CLAUDE.md's autosave
 * invariant): each scenario paints a stroke at its own point of the orientation phantom's axial
 * slice and then, without waiting for the mask to upload, (a) closes the page without
 * `beforeunload`, (b) crashes it, (c) goes offline and reloads, (d) locks, (e) signs out, (f) has
 * its session revoked, or (g) is locked from a second tab. After reopening (signing in and
 * unlocking where needed) the stroke is on screen, and it reaches the server: the reader's saved
 * mask, read back through the API, holds it.
 *
 * In (a) to (c) the mask's upload is held back (its asset slots are refused as a network failure
 * would), so only the device draft can bring the stroke back.
 */
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { FreshProject } from "./fresh.ts";
import { accountMenu, signInWithOtp, unlockWithRecoveryCode } from "./helpers.ts";
import {
  axialThroughCentre,
  maskAt,
  maskVoxels,
  openSeries,
  type Point3,
  uploadPhantom,
  volumeLoaded,
} from "./phantom.ts";
import {
  enableViewerHooks,
  instrumentPlaintext,
  LOCAL_SERVICES_ARGS,
  leaks,
  volumeHook,
} from "./viewer.ts";

const LABELMAP = "ygg.segmentation.labelmap@1";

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
      id: "tumour",
      name: "Tumour",
      type: LABELMAP,
      level: "series",
      modality: "ct",
      config: { labels: [{ id: "core", name: "Core", color: "#E5484D" }] },
    },
  ],
});

test.use({ launchOptions: { args: LOCAL_SERVICES_ARGS } });
// One project and series for the file; each scenario paints its own point.
test.describe.configure({ mode: "serial" });

let project: FreshProject;
let seriesId = "";

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000);
  ({ project } = await FreshProject.createActive("autosave-mask", MANIFEST, ["Modena"]));
  const page = await browser.newPage();
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await uploadPhantom(page, project, testInfo, "AUTO-001");
  await page.goto("/");
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  seriesId = await openSeries(page, project);
  await page.close();
});

/** Records page errors (401s of an ended session aside) and plaintext put in Blobs. */
async function watch(context: BrowserContext): Promise<string[]> {
  const errors: string[] = [];
  await context.addInitScript(instrumentPlaintext);
  await context.addInitScript(enableViewerHooks);
  context.on("page", (page) => {
    page.on("pageerror", (error) => errors.push(error.message));
  });
  return errors;
}

/** Signs in, unlocks and opens the series in the workspace. */
async function enter(page: Page): Promise<void> {
  await signInWithOtp(page, project.admin.email);
  await unlockWithRecoveryCode(page, project.admin.recoveryCode);
  await openSeries(page, project);
}

/** Unlocks on the unlock screen the workspace shows in place, and waits for the volume. */
async function unlockInPlace(page: Page): Promise<void> {
  await page.getByRole("textbox", { name: "Recovery code" }).fill(project.admin.recoveryCode);
  await page.getByRole("button", { name: "Unlock with recovery code" }).click();
  await page.getByRole("button", { name: "Not now" }).click();
  await volumeLoaded(page);
}

/** The workspace of the series, opened by URL in a new page load (the keys locked). */
async function reopen(page: Page): Promise<void> {
  await page.goto(`/projects/${project.id}/workspace?item=${seriesId}`);
  await unlockInPlace(page);
}

/** Paints one brush stroke of the core label at `point` of the axial slice z = 0. */
async function paint(page: Page, point: Point3): Promise<void> {
  await axialThroughCentre(page, seriesId);
  const tumour = page.locator('[data-guide="task-tumour"]');
  const core = tumour.locator('[data-guide="labelmap-label-core"]');
  if ((await core.getAttribute("aria-pressed")) !== "true") await core.click();
  const [x, y] = await volumeHook(page, seriesId).clientPoint("axial", point);
  await page.mouse.move(x, y);
  await expect(page.locator('[data-guide="labelmap-brush"]').first()).toBeVisible();
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(async () => (await maskAt(page, seriesId, point))[3]).toBeGreaterThan(100);
}

/** Holds back the mask's upload: its asset slots fail as a lost connection would. */
async function holdUploads(page: Page): Promise<void> {
  await page.route(
    (url) => /^\/v1\/projects\/[^/]+\/assets$/.test(url.pathname),
    (route) => (route.request().method() === "POST" ? route.abort() : route.fallback()),
  );
}

/**
 * The stroke at `point` is back on screen, then saved: the reader's mask on the server holds a
 * voxel of the core label within the brush's radius of it.
 */
async function strokeIsBack(page: Page, point: Point3): Promise<void> {
  await axialThroughCentre(page, seriesId);
  await expect
    .poll(async () => (await maskAt(page, seriesId, point))[3], {
      message: "the stroke shows again",
    })
    .toBeGreaterThan(100);
  await expect(
    page.locator('[data-guide="task-tumour"] [data-guide="labelmap-save-state"]'),
  ).toHaveText("Mask saved.", { timeout: 30_000 });
  await expect
    .poll(
      async () => {
        const [mine] = (await project.annotations(seriesId)).filter(
          ({ row }) => row.task === "tumour@1",
        );
        if (!mine) return false;
        const body = mine.payload.body as { mask: { asset: string } };
        const { voxels } = await maskVoxels(await project.readAsset(body.mask.asset));
        return voxels.some(
          ({ value, world }) =>
            value === 1 && Math.hypot(...world.map((w, axis) => w - (point[axis] ?? 0))) <= 6,
        );
      },
      { message: "the server's mask holds the stroke", timeout: 30_000 },
    )
    .toBe(true);
  expect(await leaks(page)).toEqual([]);
}

/** Waits about a second after a stroke: what the device draft may take, the upload not. */
const draftTime = (page: Page) => page.waitForTimeout(1200);

test("(a) closing the page without beforeunload keeps the stroke", async ({ context, page }) => {
  test.setTimeout(150_000);
  const errors = await watch(context);
  const point: Point3 = [-50, -50, 0];
  await enter(page);
  await holdUploads(page);
  await paint(page, point);
  await draftTime(page);
  await page.close({ runBeforeUnload: false });
  const next = await context.newPage();
  await reopen(next);
  await strokeIsBack(next, point);
  expect(errors).toEqual([]);
});

test("(b) a crashed tab keeps the stroke", async ({ context, page }) => {
  test.setTimeout(150_000);
  const errors = await watch(context);
  const point: Point3 = [50, -50, 0];
  await enter(page);
  await holdUploads(page);
  await paint(page, point);
  await draftTime(page);
  const cdp = await context.newCDPSession(page);
  const crashed = page.waitForEvent("crash");
  void cdp.send("Page.crash").catch(() => {});
  await crashed;
  await page.close().catch(() => {});
  const next = await context.newPage();
  await reopen(next);
  await strokeIsBack(next, point);
  expect(errors).toEqual([]);
});

test("(c) offline, then reloaded, keeps the stroke", async ({ context, page }) => {
  test.setTimeout(150_000);
  const errors = await watch(context);
  const point: Point3 = [-50, 50, 0];
  await enter(page);
  // The saved mask (earlier scenarios' strokes) is read before the connection goes.
  await expect(
    page.locator('[data-guide="task-tumour"] [data-guide="labelmap-task"]'),
  ).toHaveAttribute("data-mask", "ready", { timeout: 30_000 });
  await context.setOffline(true);
  await paint(page, point);
  await draftTime(page);
  await page.reload().catch(() => {});
  await context.setOffline(false);
  await reopen(page);
  await strokeIsBack(page, point);
  expect(errors).toEqual([]);
});

test("(d) Lock keeps the stroke", async ({ context, page }) => {
  test.setTimeout(150_000);
  const errors = await watch(context);
  const point: Point3 = [50, 50, 0];
  await enter(page);
  await paint(page, point);
  await accountMenu(page, project.admin.email, "Lock");
  await unlockInPlace(page);
  await strokeIsBack(page, point);
  expect(errors).toEqual([]);
});

test("(e) signing out keeps the stroke", async ({ context, page }) => {
  test.setTimeout(150_000);
  const errors = await watch(context);
  const point: Point3 = [0, 50, 0];
  await enter(page);
  await paint(page, point);
  await accountMenu(page, project.admin.email, "Sign out");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await enter(page);
  await strokeIsBack(page, point);
  expect(errors).toEqual([]);
});

test("(f) an expired session keeps the stroke", async ({ context, page }) => {
  test.setTimeout(150_000);
  const errors = await watch(context);
  const point: Point3 = [50, 0, 0];
  await enter(page);
  await paint(page, point);
  // The page's session ends (another session of the account signs every other one out); the
  // mask's upload then meets a 401.
  const signedOut = await project.admin.session.api.POST("/v1/me/sessions/sign-out-others");
  expect(signedOut.response.status).toBe(204);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible({ timeout: 30_000 });
  await enter(page);
  await strokeIsBack(page, point);
  expect(errors).toEqual([]);
});

test("(g) a Lock in a second tab keeps the stroke", async ({ context, page }) => {
  test.setTimeout(150_000);
  const errors = await watch(context);
  const point: Point3 = [-50, 0, 0];
  await enter(page);
  // The second tab first unlocks (Lock is offered to an unlocked tab).
  const second = await context.newPage();
  await second.goto("/");
  await unlockWithRecoveryCode(second, project.admin.recoveryCode);
  await paint(page, point);
  await accountMenu(second, project.admin.email, "Lock");
  await expect(page.getByRole("textbox", { name: "Recovery code" })).toBeVisible();
  await second.close();
  await unlockInPlace(page);
  await strokeIsBack(page, point);
  expect(errors).toEqual([]);
});
